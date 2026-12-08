# Reproduction of `lugos-1uq`: a released AG-UI claim reruns an approved `read` tool

Recorded on 8 December 2026, at `b4ca60e9`, for M16 judgment N-3 (ADR 0020, §4). The scratch test below ran once, outside the tree's suites, in a worktree of that commit: `node node_modules/vitest/vitest.mjs run typescript/packages/ag-ui/test/acceptance/zz-1uq-scratch.test.ts`, in the pinned Node 22 image with `--network=none`, giving 9 passed. It uses the real core, `auditedAgent`, the durable hitl desk over `memoryRunStore`, and `aguiHandler`. The audit sink refuses the `hook.decision` entry of a non-proceed `afterTool` decision (`guide`). A wrapped run store fails some writes during the first resume only. Two resumes are served with the same approvals.

## Result: partly confirmed

In every case, the first resume streams exactly `RUN_STARTED`, `RUN_ERROR(audit_failed)`, and the handler calls `release` once (`handler.ts:170-183`, since the resume is durable).

| Case (first resume) | Claim before → after resume 1 | Save points of resume 1 | Resume 2 | Executions of the read tool |
|---|---|---|---|---|
| Control, 1 call, store healthy | interrupted v0 → ended v1 | model ok, end ok | 409 `ended` (release was a no-op) | 1 |
| Control, 2 calls | interrupted v0 → ended v1 | end ok | 409 `ended` | call-1 ×1, call-2 ×1 |
| End save fails, 1 call (N-3 as inferred) | interrupted v0 → running v1, no lease, `saved: model` | model ok, end threw | 200: continues from the `model` checkpoint, ends v2 | 1: **refuted** |
| Store down during resume 1, up again at `release`, 1 call | interrupted v0 → interrupted v1, no lease | model threw | 200: `RUN_STARTED`, `RUN_ERROR(audit_failed)`, ends v2 | call-1 ×2: **confirmed** |
| End save fails, 2 calls, call-2 still running when call-1's decision is refused | interrupted v0 → interrupted v1, no lease | end threw (no model save) | 200: `RUN_STARTED`, `RUN_ERROR(audit_failed)`, ends v2 | call-1 ×2, call-2 ×2: **confirmed** |

## Mechanism

- **N-3's single-call case is fenced, though not as the ADR says.** Once the batch is complete, `flushResults` moves to the next step (`transition.ts:883`), which writes the `model` checkpoint (`transition.ts:459`) holding the tool result. `auditedAgent` aborts and drains the inner run (`audited-agent.ts:64-71`), and the loop handles a `save` before it checks the abort (`loop.ts:95`, `loop.ts:97`). So the checkpoint is written before the end save fails, and a reopened claim resumes past the tool.
- **The hole.** Nothing written after the claim survives in two cases:
  - the batch is still open: `flushResults` returns at `transition.ts:871-872` without a checkpoint, the pump returns `aborted` (`loop.ts:274`), and the end save fails;
  - the `model` checkpoint itself fails, and `unsaved()` (`transition.ts:324`) ends the run with no end save.

  The record then still holds the interrupt state and its lease. The desk's `release` (`hitl/src/runtime/approvals.ts:196-211`) checks only that a lease exists and that the version matches, so it writes `interrupted` and drops the lease. `resumeOptions` finds the same answers and claims again, and the approved read tools run a second time.
- **The ADR's fence is misdescribed.** Fact 8 and §4 say a save "moved the claim's version". No save changes the version: only `acquire` does (`core/src/ports/run-store.ts:27-30`; `hitl/src/runtime/memory-run-store.ts:48`, and `write` never changes it). What fences `release` is that an end or interrupt save drops the lease (`hitl/src/runtime/save-port.ts:58-61`), or that a checkpoint has moved past the tool. Read from the code, not run: a `write` or `external` begin save keeps the lease, so it does not fence `release` either. Its begun journal entry should make the next resume ask for an `outcomeUnknown` approval rather than rerun the tool silently.

## The scratch test

```ts
// SCRATCH (lugos-1uq), never committed: reproduces ADR 0020 §4's suspected hole end to end, with
// the real core, auditedAgent, durable hitl desk (memoryRunStore) and aguiHandler. A durable
// resume approves `read` tool calls; the audit sink refuses the afterTool `hook.decision` entry;
// the run store's writes fail in a chosen way during the first resume only. Two resumes are
// served with the same approvals; the second one runs with a healthy store.
import { type AgentEvent, defineAgent, type RunStore, type Tool } from '@lugos/core'
import { auditedAgent } from '@lugos/governance'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runRequest } from '../support/client.ts'

const DAY = 86_400_000

/**
 * `failure`: which run-store writes throw during the first resume: none, only the end save, or
 * every write (the store is down from the claim on, and up again when `release` runs).
 * `calls`: the read tool calls of the batch; with 2, call-2 is still running (it settles only on
 * abort) when call-1's afterTool decision is refused.
 */
async function scenario(failure: 'none' | 'end' | 'all', calls: 1 | 2) {
  const clock = { now: () => 1_000 }
  const inner = memoryRunStore()
  const storeLog: string[] = []
  let down: 'none' | 'end' | 'all' = 'none'
  const runs: RunStore = {
    create: (record) => inner.create(record),
    load: (runId) => inner.load(runId),
    acquire: (...args) => inner.acquire(...args),
    async write(runId, lease, update) {
      const what = update.status ?? (update.entry ? 'entry' : 'state')
      if (down === 'all' || (down === 'end' && update.status === 'ended')) {
        storeLog.push(`write ${what} v${lease.version} THROWS`)
        throw new Error('the run store is down')
      }
      const written = await inner.write(runId, lease, update)
      storeLog.push(`write ${what} v${lease.version} ${written.kind}`)
      return written
    },
  }
  const desk = createApprovals({
    store: memoryApprovalStore(),
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: 1_000 },
  })

  const executions: string[] = []
  const lookup: Tool = {
    name: 'lookup',
    description: 'Reads a record.',
    inputSchema: { type: 'object' },
    effect: 'read',
    needsApproval: true,
    execute: (input, ctx) => {
      executions.push(ctx.callId)
      if ((input as { slow?: boolean }).slow !== true) return 'record'
      return new Promise((resolve) => ctx.signal?.addEventListener('abort', () => resolve('late')))
    },
  }
  const toolCalls = [
    { type: 'tool-call' as const, callId: 'call-1', name: 'lookup', input: '{}' },
    { type: 'tool-call' as const, callId: 'call-2', name: 'lookup', input: '{"slow":true}' },
  ].slice(0, calls)
  const text = (delta: string) => [
    { type: 'text-delta' as const, delta },
    { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
  ]
  const agent = defineAgent({
    name: 'assistant',
    model: fakeModel([
      [...toolCalls, { type: 'finish', finishReason: { unified: 'tool-calls' } }],
      text('Done.'),
      text('Done again.'),
    ]),
    tools: [lookup],
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds('id-'),
    // A non-proceed afterTool decision: emitted as a `decision` event, audited as hook.decision.
    middleware: [{ afterTool: () => ({ kind: 'guide', feedback: 'cite the record' }) }],
  })

  // The first, durable run: interrupted for approval, recorded and approved.
  const firstEvents: AgentEvent[] = []
  for await (const event of agent.run('Look it up.', { durable: desk.durableRun() })) {
    firstEvents.push(event)
  }
  const interrupts = firstEvents.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
  const runId = interrupts[0]?.state.runId
  if (runId === undefined) throw new Error('not interrupted')
  await desk.record(firstEvents, { assignees: ['ana'], ttlMs: DAY })
  for (const { request } of interrupts) {
    await desk.answer(request.requestId, { actor: 'ana', answer: 'approved' })
  }

  // The audit sink refuses every hook.decision entry.
  const entries: string[] = []
  const audited = auditedAgent(agent, {
    clock,
    sink: (entry) => {
      entries.push(entry.type)
      if (entry.type === 'hook.decision') throw new Error('the audit log is full')
    },
  })

  const releases: string[] = []
  const saves: string[] = []
  let resumeNo = 0
  const handler = aguiHandler({
    agent: audited,
    start: () => ({ input: 'unused' }),
    resume: async () => {
      const ready = await desk.resumeOptions(runId)
      if (!ready.ready) return new Response(JSON.stringify(ready), { status: 409 })
      const { resume, approvals, version, durable } = ready
      const n = resumeNo
      return {
        resume,
        approvals,
        // The desk's own save port, logging each save point and its outcome.
        durable: {
          journal: durable.journal,
          async save(save) {
            try {
              const answer = await durable.save(save)
              saves.push(`resume${n} save ${save.point} ${answer.kind}`)
              return answer
            } catch (error) {
              saves.push(`resume${n} save ${save.point} threw`)
              throw error
            }
          },
        },
        release: async () => {
          releases.push(`resume${n} release(v${version})`)
          // A transient outage: the store is up again by the time the handler releases.
          down = 'none'
          await desk.release(runId, version)
        },
      }
    },
  })

  const claim = async () => {
    const record = await runs.load(runId)
    if (record === undefined) return undefined
    const { status, version, lease } = record
    return { status, version, leased: lease !== undefined, saved: record.state.saved?.point }
  }
  const serve = async () => {
    resumeNo += 1
    const before = await claim()
    const response = await handler(
      runRequest({
        ...runBody('t1', `r${resumeNo}`),
        resume: interrupts.map(({ request }) => ({
          interruptId: request.requestId,
          status: 'resolved',
          payload: {},
        })),
      }),
    )
    const body = await response.text()
    const frames =
      response.status === 200
        ? parseFrames(body).map((f) => (f.type === 'RUN_ERROR' ? `RUN_ERROR(${f.code})` : f.type))
        : [body]
    // Let a late tool settle and the detached run finish before reading the store.
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { status: response.status, frames, before, after: await claim() }
  }

  down = failure
  const first = await serve()
  down = 'none'
  const second = await serve()
  return { first, second, releases, saves, executions, storeLog, entries }
}

const cases = [
  ['none', 1],
  ['end', 1],
  ['all', 1],
  ['none', 2],
  ['end', 2],
] as const

describe('lugos-1uq scratch', () => {
  it.each(cases)('failure %s, %i call(s): report', async (failure, calls) => {
    const result = await scenario(failure, calls)
    console.log(`CASE failure=${failure} calls=${calls}`, JSON.stringify(result, null, 2))
    expect(result.first.frames).toEqual(['RUN_STARTED', 'RUN_ERROR(audit_failed)'])
  })

  it('control (store healthy, 1 or 2 calls): no reopening, each call runs once', async () => {
    for (const calls of [1, 2] as const) {
      const result = await scenario('none', calls)
      expect(result.second.status).toBe(409)
      expect(result.executions).toEqual(['call-1', 'call-2'].slice(0, calls))
    }
  })

  it('end save only fails, 1 call: the model checkpoint fences the claim, no second execution', async () => {
    const result = await scenario('end', 1)
    expect(result.releases).toEqual(['resume1 release(v1)'])
    expect(result.executions).toEqual(['call-1'])
  })

  it('store down during the resume, 1 call: the claim reopens and call-1 runs twice', async () => {
    const result = await scenario('all', 1)
    expect(result.releases[0]).toBe('resume1 release(v1)')
    expect(result.second.status).toBe(200)
    expect(result.executions).toEqual(['call-1', 'call-1'])
  })

  it('end save only fails, 2 calls: the claim reopens and call-1 runs twice', async () => {
    const result = await scenario('end', 2)
    expect(result.releases[0]).toBe('resume1 release(v1)')
    expect(result.second.status).toBe(200)
    expect(result.executions.filter((id) => id === 'call-1')).toHaveLength(2)
  })
})
```
