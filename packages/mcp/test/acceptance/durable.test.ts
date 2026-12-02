// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A server elicitation in a durable run, end to end (ADR 0010, section 4; ADR 0008): FR-MCP10,
// through `@lugos/hitl`'s desk with a run store, three processes and the official server SDK.
// A process is killed by a save that never answers: it never settles, like a dead process.
import {
  type AgentEvent,
  type Clock,
  defineAgent,
  type JsonValue,
  type ModelStreamPart,
  type SavePort,
  type Tool,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import { MCP_URL, scenarioServer, textResult } from '../conformance/in-process-server.ts'
import { formRequest, inputRequired } from '../conformance/rounds.ts'
import { callTurn, textTurn } from '../conformance/runs.ts'

const DAY = 86_400_000
const LEASE_MS = 1_000
/** The server's opaque state: a short-lived credential, in a real server. */
const CANARY = 'request-state-canary-5f1c'

function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  return {
    now: () => time,
    set(next) {
      time = next
    },
  }
}

/** The deploying agent of one process, over the tools its own connection listed. */
const deployer = (
  tools: readonly Tool[],
  clock: Clock,
  process: string,
  script: readonly (readonly ModelStreamPart[])[],
) =>
  defineAgent({
    name: 'deployer',
    model: fakeModel(script),
    tools,
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds(`${process}-`),
  })

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

/** `port`, in a process that dies at its first `settle` save: that save never answers. */
function killedAtSettle(port: SavePort) {
  let kill = () => {}
  const killed = new Promise<void>((resolve) => {
    kill = resolve
  })
  const saved: string[] = []
  const dying: SavePort = {
    journal: port.journal,
    save(save) {
      saved.push(save.point)
      if (save.point !== 'settle') return port.save(save)
      kill()
      return new Promise(() => {})
    },
  }
  return { port: dying, killed, saved }
}

describe('a server elicitation in a durable run', () => {
  it('FR-MCP10: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store: memoryRunStore(), ... }; a durable run whose untrusted (external) MCP tool asks once; the interrupt recorded and answered approved; the resumed process killed after the retry’s begin; a second process acting on desk.resumeOptions at expiresAt, when the second process runs, then it ends interrupted with an unknown-outcome request for the tool’s key; the server’s tool handler ran exactly twice; the run record’s state holds the request’s carry and the approval record does not', async () => {
    let ran = 0
    const server = scenarioServer({
      name: 'deployer',
      tools: [{ name: 'deploy', description: 'Deploys.', inputSchema: { type: 'object' } }],
      call: (_name, _args, { inputResponses }) => {
        ran += 1
        return inputResponses === undefined
          ? inputRequired({ confirm: formRequest('Deploy to production?') }, CANARY)
          : textResult('deployed')
      },
    })
    const clock = movableClock(1_000)
    const approvals = memoryApprovalStore()
    const runs = memoryRunStore()
    const desk = createApprovals({
      store: approvals,
      clock,
      runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })

    // The first process: the tool asks, the run interrupts and the process stops.
    const first = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    expect(first.tools.map(({ name, effect }) => [name, effect])).toEqual([['deploy', 'external']])
    const asking = deployer(first.tools, clock, 'p1', [
      callTurn([{ name: 'deploy', arguments: {} }]),
      textTurn('Not asked.'),
    ])
    const events = await collect(asking.run('Deploy.', { durable: desk.durableRun() }))
    await first.close()
    const asked = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
    const [question] = asked
    const runId = question?.state.runId ?? expect.fail('the run did not interrupt')
    const carry: JsonValue | undefined = question?.request.carry
    expect(JSON.stringify(carry)).toContain(CANARY)
    await desk.record(asked, { assignees: [], ttlMs: DAY, asker: 'alice' })
    const requestId = question?.request.requestId ?? ''
    const answered = await desk.answer(requestId, {
      actor: 'alice',
      answer: 'approved',
      content: { ok: true },
    })
    expect(answered.kind).toBe('ok')

    // The resumed process retries the tool call, then dies before its settle save.
    const resumed = await desk.resumeOptions(runId)
    if (!resumed.ready) expect.fail(`not ready: ${JSON.stringify(resumed)}`)
    const second = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const dying = killedAtSettle(resumed.durable)
    const retrying = deployer(second.tools, clock, 'p2', [textTurn('Deployed.')])
    const { resume, approvals: answers } = resumed
    void retrying.run(undefined, { resume, approvals: answers, durable: dying.port }).result
    await dying.killed
    await second.close()
    expect(dying.saved).toEqual(['begin', 'settle'])

    // The second process acts on resumeOptions once the dead process's lease has expired.
    const stranded = await runs.load(runId)
    // The carry is kept at rest in the run record's state, the only place that holds it.
    expect(JSON.stringify(stranded?.state)).toContain(JSON.stringify(carry))
    clock.set(stranded?.lease?.expiresAt ?? expect.fail('no lease'))
    const recovered = await desk.resumeOptions(runId)
    if (!recovered.ready) expect.fail(`not ready: ${JSON.stringify(recovered)}`)
    const third = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const recovering = deployer(third.tools, clock, 'p3', [textTurn('Deployed.')])
    const result = await recovering.run(undefined, {
      resume: recovered.resume,
      approvals: recovered.approvals,
      durable: recovered.durable,
    }).result
    await third.close()

    expect(result.stopReason).toBe('interrupted')
    const key = `${runId}:1:0`
    expect(result.state?.approvals.map(({ outcomeUnknown }) => outcomeUnknown)).toEqual([{ key }])
    expect(ran).toBe(2)
    const record = await runs.load(runId)
    expect(record?.journal.map((entry) => entry.key)).toEqual([key])
    const stored = await desk.get(requestId)
    expect(stored?.status).toBe('approved')
    expect(JSON.stringify(stored)).not.toContain(CANARY)
    expect(JSON.stringify(approvals)).not.toContain(CANARY)
  })
})
