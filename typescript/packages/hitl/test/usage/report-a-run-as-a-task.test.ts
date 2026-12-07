// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: answer "what is my run doing?" from a status endpoint, and serve runs as MCP or A2A
// tasks. `runStatus` reads a run's record from the `RunStore` at a given time; `mcpTaskStatus`
// and `a2aTaskState` map that status to each standard's value. The mapping table is in the README
// (packages/hitl/README.md, "Run status and task statuses").
import { type AgentEvent, defineAgent, type RunRecord } from '@lugos/core'
import {
  type A2aTaskState,
  a2aTaskState,
  createApprovals,
  type FinishedStopReason,
  type McpTaskStatus,
  mcpTaskStatus,
  memoryApprovalStore,
  memoryRunStore,
  type RunStatus,
  runStatus,
} from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const LEASE_MS = 10_000

/** What a status endpoint returns for one run. */
function taskView(record: RunRecord, now: number) {
  const status = runStatus(record, now)
  return { status, mcp: mcpTaskStatus(status), a2a: a2aTaskState(status) }
}

const runIdOf = (events: readonly AgentEvent[]): string =>
  events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0] ?? ''

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('report a run as a task', () => {
  it('given durable runs that paused for approval, ended with an output, failed, and died holding a lease, when a status endpoint reads their records, then they read input_required, completed with the output, failed with the error of the run, and working until the lease expires', async () => {
    let now = 1_000
    const runStore = memoryRunStore()
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => now },
      runs: { store: runStore, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    const agent = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Draft ready.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [
        {
          name: 'publish',
          description: 'Publishes.',
          inputSchema: { type: 'object' },
          effect: 'external',
          needsApproval: true,
          execute: () => 'published',
        },
      ],
      budget: { maxSteps: 4 },
      ids: sequentialIds('run-'),
    })
    const read = async (runId: string) => {
      const record = await runStore.load(runId)
      if (record === undefined) throw new Error(`no record for ${runId}`)
      return taskView(record, now)
    }

    const paused = runIdOf(
      await eventsOf(agent.run('Publish the draft.', { durable: desk.durableRun() })),
    )
    expect(await read(paused)).toEqual({
      status: { kind: 'interrupted' },
      mcp: 'input_required',
      a2a: 'TASK_STATE_INPUT_REQUIRED',
    })

    const ended = runIdOf(
      await eventsOf(agent.run('Write a draft.', { durable: desk.durableRun() })),
    )
    expect(await read(ended)).toEqual({
      status: { kind: 'finished', stopReason: 'end', output: 'Draft ready.' },
      mcp: 'completed',
      a2a: 'TASK_STATE_COMPLETED',
    })

    // A run whose model fails ends with run.error: the task completed (MCP) or failed (A2A).
    const broken = defineAgent({
      name: 'writer',
      model: fakeModel([[{ type: 'error', error: new Error('The upstream service is down.') }]]),
      budget: { maxSteps: 2 },
      ids: sequentialIds('broken-'),
    })
    const failedEvents = await eventsOf(broken.run('Write.', { durable: desk.durableRun() }))
    const last = failedEvents.at(-1)
    if (last?.type !== 'run.error') throw new Error(`no run.error: ${JSON.stringify(last)}`)
    expect(await read(runIdOf(failedEvents))).toEqual({
      status: { kind: 'failed', error: last.error },
      mcp: 'completed',
      a2a: 'TASK_STATE_FAILED',
    })

    // A run whose process is busy in a tool call holds a lease: working while it is live, then
    // stranded once it expires (its process died or stopped writing).
    let started = () => {}
    const busy = new Promise<void>((resolve) => {
      started = resolve
    })
    const slow = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'render', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [
        {
          name: 'render',
          description: 'Renders the draft.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => {
            started()
            return new Promise(() => {}) // never returns: the process dies here
          },
        },
      ],
      budget: { maxSteps: 2 },
      ids: sequentialIds('slow-'),
    })
    void eventsOf(slow.run('Render the draft.', { durable: desk.durableRun() }))
    await busy
    const lease = (await runStore.load('slow-1'))?.lease
    expect(await read('slow-1')).toEqual({
      status: { kind: 'running' },
      mcp: 'working',
      a2a: 'TASK_STATE_WORKING',
    })
    now = (lease?.expiresAt ?? 0) - 1
    expect((await read('slow-1')).status).toEqual({ kind: 'running' })
    now += 1 // expiresAt: from this instant any resumeOptions may take the run over
    expect(await read('slow-1')).toEqual({
      status: { kind: 'stranded' },
      mcp: 'working',
      a2a: 'TASK_STATE_WORKING',
    })
  })

  it('given each way a run can finish or fail, when it is mapped, then MCP reads completed except cancelled for an abort, and A2A tells success, failure, refusal and cancellation apart', () => {
    const finished = (stopReason: FinishedStopReason): RunStatus => ({
      kind: 'finished',
      stopReason,
    })
    const failed: RunStatus = {
      kind: 'failed',
      error: { name: 'LugosError', message: 'The model failed.', code: 'model_failed' },
    }
    const table = [
      [finished('end'), 'completed', 'TASK_STATE_COMPLETED'],
      [finished('max_steps'), 'completed', 'TASK_STATE_FAILED'],
      [finished('budget'), 'completed', 'TASK_STATE_FAILED'],
      [finished('denied'), 'completed', 'TASK_STATE_REJECTED'],
      [finished('aborted'), 'cancelled', 'TASK_STATE_CANCELED'],
      [failed, 'completed', 'TASK_STATE_FAILED'],
    ] as const
    for (const [status, mcp, a2a] of table) {
      expect([mcpTaskStatus(status), a2aTaskState(status)], JSON.stringify(status)).toEqual([
        mcp,
        a2a,
      ])
    }
    expectTypeOf(mcpTaskStatus).returns.toEqualTypeOf<McpTaskStatus>()
    expectTypeOf(a2aTaskState).returns.toEqualTypeOf<A2aTaskState>()
    // @ts-expect-error: an interrupted run is not finished; it has a status of its own.
    finished('interrupted')
  })

  it('given records a run store may hold from another writer, when runStatus reads them, then an end without output is finished without output, an end that says interrupted is interrupted, and an ended record without its end is failed', async () => {
    const runStore = memoryRunStore()
    const desk = createApprovals({
      store: memoryApprovalStore(),
      clock: { now: () => 0 },
      runs: { store: runStore, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    const agent = defineAgent({
      name: 'writer',
      model: fakeModel([
        [
          { type: 'text-delta', delta: 'Hi.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      budget: { maxSteps: 2 },
      ids: sequentialIds('run-'),
    })
    await eventsOf(agent.run('Hello.', { durable: desk.durableRun() }))
    const stored = await runStore.load('run-1')
    if (stored === undefined) throw new Error('no record')
    const { end: _, ...withoutEnd } = stored
    expect(runStatus({ ...stored, end: { stopReason: 'budget' } }, 0)).toEqual({
      kind: 'finished',
      stopReason: 'budget',
    })
    expect(runStatus({ ...stored, end: { stopReason: 'interrupted' } }, 0)).toEqual({
      kind: 'interrupted',
    })
    expect(runStatus(withoutEnd, 0)).toEqual({
      kind: 'failed',
      error: { name: 'Error', message: 'The run record ended without its end.' },
    })
  })
})
