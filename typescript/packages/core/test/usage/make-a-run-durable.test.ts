// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: survive a crash. A durable run hands each save point to a SavePort the application
// supplies (here an in-memory record; @lugos/hitl provides one over a RunStore): checkpoints of
// its state, a journal entry before and after each write or external tool call, and its end. After
// a crash, the run resumes from its last checkpoint with the journal, so that a tool call with a
// saved outcome never runs twice, and one that may have run asks a human first.
// Guide: packages/core/README.md, API surface, `RunOptions.durable`, `Tool.idempotent`,
// `ToolContext.idempotencyKey`.

import {
  type AgentEvent,
  type CheckpointPoint,
  defineAgent,
  type JournalEntry,
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type RunEnd,
  requestByteLength,
  type Save,
  type SavePort,
  type SerializedRunState,
  type Tool,
  type ToolOutcome,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

function sequentialIds(prefix: string) {
  let count = 0
  return { next: () => `${prefix}${++count}` }
}

/** The application's run record behind a SavePort: in memory here, a database row in practice. */
function memoryRecord(
  journal: readonly JournalEntry[] = [],
  answer: (save: Save) => 'ok' | 'lost' | 'throw' = () => 'ok',
) {
  const saves: Save[] = []
  const port: SavePort = {
    journal,
    async save(save) {
      saves.push(save)
      const kind = answer(save)
      if (kind === 'throw') throw new Error('the database is down')
      return { kind }
    },
  }
  /** The first checkpoint saved at `point` (step 1's), as a recovery would read it back. */
  const checkpoint = (point: CheckpointPoint): SerializedRunState => {
    const found = saves.find((save) => save.point === point)
    if (found === undefined || !('state' in found)) throw new Error(`no ${point} checkpoint`)
    return JSON.parse(JSON.stringify(found.state))
  }
  return { port, saves, checkpoint }
}

const lookupAndPublish: ModelStreamPart[] = [
  { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
  { type: 'tool-call', callId: 'c2', name: 'publish', input: '{"post":"hello"}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const say = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]

/** A blog agent: lookup reads, publish writes and forwards its idempotency key to the service. */
function blog(
  turns: readonly (readonly ModelStreamPart[])[],
  options: { readonly idempotent?: boolean; readonly effect?: 'write' | 'external' } = {},
) {
  const published: string[] = []
  const lookup: Tool = {
    name: 'lookup',
    description: 'Read the draft.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: () => ({ draft: 'hello' }),
  }
  const publish: Tool = {
    name: 'publish',
    description: 'Publish a post.',
    inputSchema: { type: 'object' },
    effect: options.effect ?? 'write',
    ...(options.idempotent && { idempotent: true }),
    execute(_input, ctx) {
      published.push(ctx.idempotencyKey) // e.g. sent as an Idempotency-Key header
      return { url: '/posts/1' }
    },
  }
  const scripted = scriptedModel(turns)
  const agent = defineAgent({
    name: 'blog',
    model: scripted.model,
    tools: [lookup, publish],
    budget: { maxSteps: 4 },
    ids: sequentialIds('blog-'),
  })
  return { agent, published, requests: scripted.requests }
}

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('make a run durable', () => {
  it('given a durable run with a read and a write tool, when it runs, then it saves checkpoints, a begin and a settle around the write call only, and its end; tools get runId:step:index as idempotency key', async () => {
    const { agent, published } = blog([lookupAndPublish, say('Published.')])
    const record = memoryRecord()

    const result = await agent.run('Publish my draft.', { durable: record.port }).result
    // An external tool (one that calls another service) is journaled the same way.
    const external = blog([lookupAndPublish, say('Published.')], { effect: 'external' })
    const externalRecord = memoryRecord()
    await external.agent.run('Publish my draft.', { durable: externalRecord.port }).result
    expect(externalRecord.saves.map((save) => save.point)).toEqual(
      record.saves.map((save) => save.point),
    )

    expect(result.stopReason).toBe('end')
    expect(record.saves.map((save) => save.point)).toEqual([
      'created',
      'model',
      'reply',
      'begin',
      'settle',
      'model',
      'reply',
      'end',
    ])
    expect(published).toEqual(['blog-1:1:1'])
    expect(record.saves[3]).toEqual({ point: 'begin', entry: { key: 'blog-1:1:1' } })
    const settle = record.saves[4]
    const outcome: ToolOutcome | undefined =
      settle && 'entry' in settle ? settle.entry.outcome : undefined
    expect(outcome).toEqual({ type: 'returned', value: { url: '/posts/1' } })
    for (const point of ['created', 'model', 'reply'] as const) {
      expect(record.checkpoint(point).saved).toEqual({ point })
    }
    const last = record.saves.at(-1)
    const end: RunEnd | undefined = last && 'end' in last ? last.end : undefined
    expect(end).toEqual({ stopReason: 'end', output: 'Published.' })
  })

  it('given a crash after the reply checkpoint, with the journal holding the outcome of the write call, when the run resumes from the checkpoint, then publish does not run again and the model receives the saved outcome', async () => {
    const original = blog([lookupAndPublish, say('Published.')])
    const first = memoryRecord()
    await original.agent.run('Publish my draft.', { durable: first.port }).result
    const journal = first.saves.flatMap((save) =>
      'entry' in save && save.point === 'settle' ? [save.entry] : [],
    )

    const recovered = blog([say('Published.')])
    const again = memoryRecord(journal)
    const result = await recovered.agent.run(undefined, {
      resume: first.checkpoint('reply'),
      durable: again.port,
    }).result

    expect(result.stopReason).toBe('end')
    expect(recovered.published).toEqual([])
    expect(recovered.requests[0]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: [
        { name: 'lookup' },
        { name: 'publish', kind: 'value', output: { url: '/posts/1' } },
      ],
    })
  })

  it('given a crash during the write call (its begin is journaled, not its outcome), when the run resumes, then it asks a human whether to retry: approved runs it once with the same key, denied tells the model tool_outcome_unknown', async () => {
    const original = blog([lookupAndPublish, say('Published.')])
    const first = memoryRecord()
    await original.agent.run('Publish my draft.', { durable: first.port }).result
    const begun: JournalEntry[] = [{ key: 'blog-1:1:1' }]
    const checkpoint = first.checkpoint('reply')

    const recovering = blog([])
    const events = await eventsOf(
      recovering.agent.run(undefined, { resume: checkpoint, durable: memoryRecord(begun).port }),
    )
    const asked = events.find((event) => event.type === 'interrupt')
    expect(recovering.published).toEqual([])
    expect(asked?.type === 'interrupt' && asked.request).toMatchObject({
      reason: 'publish may have run: its outcome is unknown',
      call: { callId: 'c2', name: 'publish' },
      effect: 'write',
      outcomeUnknown: { key: 'blog-1:1:1' },
    })
    if (asked?.type !== 'interrupt') throw new Error('no unknown-outcome request')
    const state: SerializedRunState = JSON.parse(JSON.stringify(asked.state))
    const requestId = asked.request.requestId

    const retried = blog([say('Published.')])
    const retry = memoryRecord(begun)
    await retried.agent.run(undefined, {
      resume: state,
      approvals: { [requestId]: { answer: 'approved' } },
      durable: retry.port,
    }).result
    expect(retried.published).toEqual(['blog-1:1:1'])
    expect(retry.saves.find((save) => save.point === 'begin')).toEqual({
      point: 'begin',
      entry: { key: 'blog-1:1:1', attempt: requestId },
    })

    const refused = blog([say('Not published.')])
    await refused.agent.run(undefined, {
      resume: state,
      approvals: { [requestId]: { answer: 'denied', reason: 'check the site first' } },
      durable: memoryRecord(begun).port,
    }).result
    expect(refused.published).toEqual([])
    expect(refused.requests[0]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: [
        {},
        {
          name: 'publish',
          kind: 'error',
          output: { code: 'tool_outcome_unknown', message: 'check the site first' },
        },
      ],
    })
  })

  it('given an idempotent write tool whose call may have run, when the run resumes, then it runs again with the same key without asking anyone', async () => {
    const original = blog([lookupAndPublish, say('Published.')], { idempotent: true })
    const first = memoryRecord()
    await original.agent.run('Publish my draft.', { durable: first.port }).result

    const recovered = blog([say('Published.')], { idempotent: true })
    const events = await eventsOf(
      recovered.agent.run(undefined, {
        resume: first.checkpoint('reply'),
        durable: memoryRecord([{ key: 'blog-1:1:1' }]).port,
      }),
    )

    expect(events.some((event) => event.type === 'interrupt')).toBe(false)
    expect(recovered.published).toEqual(['blog-1:1:1'])
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  })

  it('given a crash during a model call, when the run resumes from its model checkpoint, then the lost model call is charged at its worst case but is not a step', async () => {
    const original = scriptedModel([say('Draft.')])
    const writer = (model: ModelPort) =>
      defineAgent({ name: 'writer', model, budget: { maxSteps: 1 }, ids: sequentialIds('w-') })
    const first = memoryRecord()
    await writer(original.model).run('Write.', { durable: first.port }).result
    const lostRequest = original.requests[0]
    if (lostRequest === undefined) throw new Error('no model call')

    const again = scriptedModel([say('Draft.')])
    const events = await eventsOf(
      writer(again.model).run(undefined, {
        resume: first.checkpoint('model'),
        durable: memoryRecord().port,
      }),
    )

    expect(events.slice(1, 3)).toEqual([
      {
        type: 'usage',
        usage: { inputTokens: requestByteLength(lostRequest), outputTokens: 0, estimated: true },
      },
      { type: 'step.started', step: 1 },
    ])
    expect(again.requests).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  })

  it('given a save answered lost or a save that throws, when the run reaches it, then the run ends with run.error lease_lost or run_store_failed, a value; and a checkpoint resumes only with durable', async () => {
    const lost = await blog([say('Hi.')]).agent.run('Hi', {
      durable: memoryRecord([], (save) => (save.point === 'model' ? 'lost' : 'ok')).port,
    }).result
    expect(lost.error).toEqual({
      name: 'LugosError',
      message: 'another execution holds the run',
      code: 'lease_lost',
    })

    const down = await blog([say('Hi.')]).agent.run('Hi', {
      durable: memoryRecord([], (save) => (save.point === 'reply' ? 'throw' : 'ok')).port,
    }).result
    expect(down.error).toEqual({
      name: 'LugosError',
      message: 'the database is down',
      code: 'run_store_failed',
    })

    const first = memoryRecord()
    await blog([say('Hi.')]).agent.run('Hi', { durable: first.port }).result
    expect(() => blog([]).agent.run(undefined, { resume: first.checkpoint('model') })).toThrow(
      LugosConfigError,
    )
  })
})
