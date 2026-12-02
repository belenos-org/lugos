// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Durable runs (ADR 0011, section 10; ADR 0008): FR-A2A9 and FR-A2A10, through `@lugos/hitl`'s
// desk with a run store, several processes and the in-process server. A process is killed by a
// save that never answers: it never settles, like a dead process.
import {
  type AgentEvent,
  type Clock,
  defineAgent,
  type ModelStreamPart,
  type SavePort,
  type Tool,
  type ToolContext,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { tckExecutor } from '../support/executor.ts'
import { SEND_MESSAGE, testFetch } from '../support/fetch.ts'
import { callTurn, textTurn, toolResultsIn } from '../support/runs.ts'
import { AGENT_URL, a2aServer, agentCard, isRecord } from '../support/server.ts'

type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

const DAY = 86_400_000
const LEASE_MS = 1_000

function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  return {
    now: () => time,
    set(next) {
      time = next
    },
  }
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

const interruptsIn = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

/** `port`, in a process that dies at its first `settle` save: that save never answers. */
function killedAtSettle(port: SavePort) {
  let kill = () => {}
  const killed = new Promise<void>((resolve) => {
    kill = resolve
  })
  const dying: SavePort = {
    journal: port.journal,
    save(save) {
      if (save.point !== 'settle') return port.save(save)
      kill()
      return new Promise(() => {})
    },
  }
  return { port: dying, killed }
}

/** The world the processes share: a server, a desk with its stores, and a clock. */
function world() {
  const server = tckExecutor()
  const wire = testFetch(a2aServer({ card: agentCard(), executor: server.executor }))
  const clock = movableClock(1_000)
  const approvals = memoryApprovalStore()
  const runs = memoryRunStore()
  const desk = createApprovals({
    store: approvals,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
  })
  const keys: string[] = []
  let processes = 0
  /** A new process: a new connection and agent over it, following `script`. */
  const process = async (script: readonly (readonly ModelStreamPart[])[]) => {
    const { tool } = await connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'weather' })
    const recording: Tool = {
      ...tool,
      execute: (input: unknown, ctx: ToolContext) => {
        keys.push(ctx.idempotencyKey)
        return tool.execute(input, ctx)
      },
    }
    const model = fakeModel(script)
    const agent = defineAgent({
      name: 'assistant',
      model,
      tools: [recording],
      budget: { maxSteps: 4 },
      clock,
      ids: sequentialIds(`p${++processes}-`),
    })
    return { agent, model }
  }
  const messages = () =>
    wire.requests
      .filter(({ rpcMethod }) => rpcMethod === SEND_MESSAGE)
      .map(({ params }) => (isRecord(params.message) ? params.message : {}))
  /** Records `asked` and answers its one request approved, with `content` when given. */
  const approve = async (asked: readonly InterruptEvent[], content?: { reply: string }) => {
    await desk.record(asked, { assignees: [], ttlMs: DAY, asker: 'alice' })
    const requestId = asked[0]?.request.requestId ?? expect.fail('nothing asked')
    const answered = await desk.answer(requestId, {
      actor: 'alice',
      answer: 'approved',
      ...(content !== undefined && { content }),
    })
    expect(answered.kind).toBe('ok')
    return requestId
  }
  /** The options of a ready run, or a failure. */
  const ready = async (runId: string) => {
    const options = await desk.resumeOptions(runId)
    if (!options.ready) return expect.fail(`not ready: ${JSON.stringify(options)}`)
    return options
  }
  return { server, wire, clock, approvals, runs, desk, keys, process, messages, approve, ready }
}

type World = ReturnType<typeof world>

/** After a process died at `runId`'s settle: the next one recovers, is asked, and is approved. */
async function recoverAndRetry(shared: World, runId: string) {
  const stranded = await shared.runs.load(runId)
  shared.clock.set(stranded?.lease?.expiresAt ?? expect.fail('no lease'))
  const recovering = await shared.ready(runId)
  const second = await shared.process([textTurn('Not asked.')])
  const recovered = await collect(
    second.agent.run(undefined, {
      resume: recovering.resume,
      approvals: recovering.approvals,
      durable: recovering.durable,
    }),
  )
  const asked = interruptsIn(recovered)
  const before = shared.messages().length
  await shared.approve(asked)
  const retrying = await shared.ready(runId)
  const third = await shared.process([textTurn('Done.')])
  await third.agent.run(undefined, {
    resume: retrying.resume,
    approvals: retrying.approvals,
    durable: retrying.durable,
  }).result
  return { recovered, asked, retried: shared.messages().slice(before) }
}

describe('A2A tools in durable runs', () => {
  it('FR-A2A9: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store: memoryRunStore(), ... }; a durable run whose (external) A2A tool asks once; the interrupt recorded and answered approved through the desk; a second process with a new connection acting on desk.resumeOptions, when the second process runs, then it ends end with the task’s value; the server saw exactly one first message and one follow-up, on the same task; the run record’s state holds the request’s carry and the approval record does not', async () => {
    const shared = world()
    const first = await shared.process([
      callTurn('weather', 'tck-input-required weather'),
      textTurn('Not asked.'),
    ])
    const events = await collect(
      first.agent.run('Ask the remote agent.', { durable: shared.desk.durableRun() }),
    )
    const asked = interruptsIn(events)
    expect(asked).toHaveLength(1)
    const [question] = asked
    const runId = question?.state.runId ?? expect.fail('the run did not interrupt')
    const carry = question?.request.carry ?? expect.fail('no carry')
    const requestId = await shared.approve(asked, { reply: 'Paris' })

    // The carry is kept at rest in the run record's state.
    const waiting = await shared.runs.load(runId)
    expect(JSON.stringify(waiting?.state)).toContain(JSON.stringify(carry))
    const resumed = await shared.ready(runId)
    const second = await shared.process([textTurn('Sunny in Paris.')])
    const result = await second.agent.run(undefined, {
      resume: resumed.resume,
      approvals: resumed.approvals,
      durable: resumed.durable,
    }).result

    expect(result.stopReason).toBe('end')
    const [seen, followUp] = shared.server.seen
    expect(toolResultsIn(second.model.requests[0])).toMatchObject([
      {
        kind: 'value',
        output: {
          text: 'It is sunny in Paris.',
          taskId: seen?.taskId ?? 'unseen',
          contextId: seen?.contextId ?? 'unseen',
        },
      },
    ])
    expect(shared.server.seen.map(({ followUp: again }) => again)).toEqual([false, true])
    expect(followUp?.taskId).toBe(seen?.taskId)
    const stored = await shared.desk.get(requestId)
    expect(stored?.status).toBe('approved')
    expect(JSON.stringify(stored)).not.toContain(JSON.stringify(carry))
    expect(JSON.stringify(stored)).not.toContain(seen?.taskId ?? 'unseen')
  })

  it('FR-A2A10: given a durable run whose save port stops answering at the tool’s settle after its first SendMessage reached the server (the process dies); the same after the round-1 follow-up of FR-A2A7 reached it, when each is recovered and its unknown-outcome request is answered approved, then each recovery ends interrupted with an unknown-outcome request for the tool’s key; approved, execute runs once more and sends one SendMessage whose messageId equals the first message’s, <key>:0, with no taskId or contextId', async () => {
    // The process dies after its first message reached the server.
    const early = world()
    const dying = killedAtSettle(early.desk.durableRun())
    const first = await early.process([callTurn('weather', 'tck-complete-task weather')])
    void first.agent.run('Ask the remote agent.', { durable: dying.port }).result
    await dying.killed
    expect(early.server.seen).toHaveLength(1)
    const [key] = early.keys
    const runId = key?.split(':')[0] ?? expect.fail('the tool never ran')
    const one = await recoverAndRetry(early, runId)
    expect(one.recovered.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'interrupted' })
    expect(one.asked.map(({ request }) => request.outcomeUnknown)).toEqual([{ key }])
    expect(early.keys).toEqual([key, key])
    expect(one.retried).toEqual([
      { messageId: `${key}:0`, role: 'ROLE_USER', parts: [{ text: 'tck-complete-task weather' }] },
    ])
    expect(early.messages()[0]?.messageId).toBe(`${key}:0`)

    // The process dies after the round-1 follow-up reached the server.
    const late = world()
    const asking = await late.process([
      callTurn('weather', 'tck-input-required weather'),
      textTurn('Not asked.'),
    ])
    const events = await collect(
      asking.agent.run('Ask the remote agent.', { durable: late.desk.durableRun() }),
    )
    const [question] = interruptsIn(events)
    const lateRun = question?.state.runId ?? expect.fail('the run did not interrupt')
    await late.approve(interruptsIn(events), { reply: 'Paris' })
    const resuming = await late.ready(lateRun)
    const killed = killedAtSettle(resuming.durable)
    const second = await late.process([textTurn('Not asked.')])
    void second.agent.run(undefined, {
      resume: resuming.resume,
      approvals: resuming.approvals,
      durable: killed.port,
    }).result
    await killed.killed
    expect(late.server.seen.map(({ followUp }) => followUp)).toEqual([false, true])
    const [lateKey] = late.keys
    const two = await recoverAndRetry(late, lateRun)
    expect(two.asked.map(({ request }) => request.outcomeUnknown)).toEqual([{ key: lateKey }])
    expect(late.keys).toEqual([lateKey, lateKey, lateKey])
    expect(two.retried).toEqual([
      {
        messageId: `${lateKey}:0`,
        role: 'ROLE_USER',
        parts: [{ text: 'tck-input-required weather' }],
      },
    ])
  })
})
