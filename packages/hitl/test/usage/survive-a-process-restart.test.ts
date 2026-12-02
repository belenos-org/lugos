// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep approvals across process restarts. Nothing lives in memory between the pause, the
// answer and the resume: the desk reads everything from its `ApprovalStore`. `memoryApprovalStore`
// serializes to JSON, which stands for your database here. The guide restarts once, before the
// answer (docs/guides/hitl.md, "A complete program"); this file restarts after each step, so the
// answers and the claim must survive too.
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import {
  createApprovals,
  type MemoryApprovalStore,
  type MemoryApprovalStoreJSON,
  memoryApprovalStore,
} from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** What one process would write to disk, and what the next one reads back. */
const restart = (store: MemoryApprovalStore): MemoryApprovalStore =>
  memoryApprovalStore.fromJSON(JSON.parse(JSON.stringify(store)))

/**
 * The same agent definition, as each process builds it at start-up. The scripted model of each
 * process plays only the model calls that process makes: the tool call before the pause, the
 * final text after the resume.
 */
function publisher(ran: string[], ids: string, replies: 'before' | 'after') {
  const publish: Tool = {
    name: 'publish',
    description: 'Publishes the draft.',
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => {
      ran.push('publish')
      return 'published'
    },
  }
  return defineAgent({
    name: 'publisher',
    model: fakeModel([
      replies === 'before'
        ? [
            { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ]
        : [
            { type: 'text-delta', delta: 'Published.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
    ]),
    tools: [publish],
    budget: { maxSteps: 4 },
    ids: sequentialIds(ids),
  })
}

describe('survive a process restart', () => {
  it('FR-H3: given a run interrupted in one process, when other processes restored from the JSON store answer it, then resume it, then the run resumes with its original runId, the approved tool runs once, the run ends with end, and the answer and the claim survive each restart', async () => {
    const ran: string[] = []
    // Process 1: the run pauses and its request is recorded.
    const events: AgentEvent[] = []
    for await (const event of publisher(ran, 'p1-', 'before').run('Publish the draft.'))
      events.push(event)
    const first = memoryApprovalStore()
    await createApprovals({ store: first, clock: fixedClock(1_000) }).record(events, {
      assignees: ['editor'],
      ttlMs: 86_400_000,
    })
    const runId = events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0]

    // Process 2: a reviewer answers from the queue.
    const second = restart(first)
    const reviewer = createApprovals({ store: second, clock: fixedClock(2_000) })
    const [request] = await reviewer.queue({ assignee: 'editor' })
    if (request === undefined) throw new Error('the request did not survive the restart')
    expect(request.runId).toBe(runId)
    await reviewer.answer(request.requestId, { actor: 'editor', answer: 'approved' })

    // Process 3: the answer is still there; the resume claims the run.
    const third = restart(second)
    const worker = createApprovals({ store: third, clock: fixedClock(3_000) })
    expect(await worker.get(request.requestId)).toMatchObject({
      status: 'approved',
      answeredBy: 'editor',
    })
    const ready = await worker.resumeOptions(request.runId)
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const resumed: AgentEvent[] = []
    const run = publisher(ran, 'p3-', 'after').run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
    })
    for await (const event of run) resumed.push(event)
    // The same run goes on: its events carry the runId of process 1, not a new one.
    expect(resumed[0]).toMatchObject({ type: 'run.started', runId })
    expect(await run.result).toMatchObject({ stopReason: 'end', output: 'Published.' })
    expect(ran).toEqual(['publish'])

    // Process 4: the claim survived too, so a late double click runs nothing.
    const fourth = createApprovals({ store: restart(third), clock: fixedClock(4_000) })
    expect(await fourth.resumeOptions(request.runId)).toEqual({ ready: false, reason: 'claimed' })
  })

  it('given a memory store, when it is serialized, then toJSON gives MemoryApprovalStoreJSON, the runs and records it holds, which fromJSON reads back', () => {
    const store = memoryApprovalStore()
    expectTypeOf(store.toJSON()).toEqualTypeOf<MemoryApprovalStoreJSON>()
    expectTypeOf<
      ReturnType<typeof memoryApprovalStore.fromJSON>
    >().toEqualTypeOf<MemoryApprovalStore>()
    expect(store.toJSON()).toEqual({ runs: [], records: [] })
    expect(memoryApprovalStore.fromJSON(store.toJSON()).toJSON()).toEqual(store.toJSON())
  })
})
