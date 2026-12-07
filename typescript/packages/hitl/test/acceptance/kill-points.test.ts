// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The outer acceptance checks of M5 (ADR 0008, section 11): a run killed or paused at every
// boundary of the scenario is recovered by a second process through the desk, with at most one
// execution per idempotency key and per approval. Written red first in T2a; T6 renames it.
import type { AgentEvent, ApprovalRecord, Clock } from '@lugos/core'
import { sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { createApprovals } from '../../src/index.ts'
import type { Database, Process, Stop, World } from '../support/kill-points.ts'
import {
  AGENT,
  ANSWER,
  consume,
  emptyWorld,
  INPUT,
  jsonDatabase,
  movableClock,
  outcomeOf,
  readRecord,
  scenarioAgent,
  startProcess,
  summedUsage,
  THREAD,
  untilEndOrHalt,
} from '../support/kill-points.ts'

const LEASE_MS = 1_000
const RECORDING = { assignees: ['editor'], ttlMs: 600_000 } as const
const UNCRASHED = { stopReason: 'end', output: ANSWER }

type Sweep = 'approved' | 'denied'
type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

/** One test world: the JSON database, the world outside, the clock, and every execution. */
type Setting = {
  readonly db: Database
  readonly world: World
  readonly clock: Clock & { set(time: number): void }
  readonly executions: AgentEvent[][]
  readonly publishNeedsApproval: boolean
  /** Unknown-outcome requests answered, by answer. */
  readonly unknown: { approved: number; denied: number }
  processes: number
}

function setting(publishNeedsApproval = false): Setting {
  return {
    db: jsonDatabase(),
    world: emptyWorld(),
    clock: movableClock(0),
    executions: [],
    publishNeedsApproval,
    unknown: { approved: 0, denied: 0 },
    processes: 0,
  }
}

/** A process with its own agent ids (`p<n>-`), lease ids (`p<n>-lease-`) and desk. */
function processIn(world: Setting, stop?: Stop) {
  const number = ++world.processes
  const process = startProcess(world.db, world.world, stop)
  const desk = createApprovals({
    store: process.approvals,
    clock: world.clock,
    runs: { store: process.runs, ids: sequentialIds(`p${number}-lease-`), leaseMs: LEASE_MS },
  })
  const agent = scenarioAgent(process, {
    clock: world.clock,
    ids: sequentialIds(`p${number}-`),
    publishNeedsApproval: world.publishNeedsApproval,
  })
  return { number, process, desk, agent }
}
type Proc = ReturnType<typeof processIn>

/** Starts the scenario's new run in a process; its run id is `p<n>-1`. */
function newRun(world: Setting, proc: Proc) {
  const durable = proc.process.durable(proc.desk.durableRun())
  const run = consume(
    proc.agent.run(INPUT, {
      conversation: { store: proc.process.conversations, id: THREAD },
      durable,
    }),
  )
  world.executions.push(run.events)
  return { runId: `p${proc.number}-1`, run }
}

const interruptsOf = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

/** Answers recorded requests: tool approvals approved, unknown outcomes as the sweep says. */
async function answer(
  world: Setting,
  proc: Proc,
  records: readonly Pick<ApprovalRecord, 'requestId' | 'outcomeUnknown'>[],
  sweep: Sweep,
) {
  for (const record of records) {
    const decision = record.outcomeUnknown === undefined ? 'approved' : sweep
    if (record.outcomeUnknown !== undefined) world.unknown[decision]++
    const answered = await proc.desk.answer(
      record.requestId,
      decision === 'approved'
        ? { answer: 'approved', actor: 'editor' }
        : { answer: 'denied', actor: 'editor', reason: 'Check the site first.' },
    )
    expect(answered.kind).toBe('ok')
  }
}

const requestsAsRecords = (asked: readonly InterruptEvent[]) =>
  asked.map(({ request }) => ({
    requestId: request.requestId,
    ...(request.outcomeUnknown && { outcomeUnknown: request.outcomeUnknown }),
  }))

/**
 * The second process: acts on `desk.resumeOptions` until the run ends, as ADR 0008, section 11,
 * says. Returns the run's id (a restarted run has a new one), its outcome and how it was read.
 */
async function recover(world: Setting, proc: Proc, first: string, sweep: Sweep) {
  let runId = first
  for (let round = 0; round < 8; round++) {
    const ready = await proc.desk.resumeOptions(runId, { agent: AGENT })
    if (ready.ready) {
      const run = consume(
        proc.agent.run(undefined, {
          resume: ready.resume,
          approvals: ready.approvals,
          durable: proc.process.durable(ready.durable),
          conversation: { store: proc.process.conversations },
        }),
      )
      world.executions.push(run.events)
      const events = await run.done
      const asked = interruptsOf(events)
      if (asked.length === 0) return { runId, outcome: outcomeOf(events), read: 'run' as const }
      await proc.desk.record(asked, RECORDING)
      await answer(world, proc, requestsAsRecords(asked), sweep)
    } else if ('pending' in ready) {
      await answer(world, proc, ready.pending, sweep)
    } else if (ready.reason === 'ended') {
      return { runId, outcome: ready.end, read: 'ended' as const }
    } else if (ready.reason === 'unrecorded') {
      await proc.desk.record(ready.requests, RECORDING)
    } else if (ready.reason === 'missing') {
      const restarted = newRun(world, proc)
      runId = restarted.runId
      const events = await restarted.run.done
      const asked = interruptsOf(events)
      if (asked.length === 0) {
        return { runId, outcome: outcomeOf(events), read: 'restarted' as const }
      }
      await proc.desk.record(asked, RECORDING)
      await answer(world, proc, requestsAsRecords(asked), sweep)
    } else {
      throw new Error(`the second process could not resume ${runId}: ${ready.reason}`)
    }
  }
  throw new Error(`run ${runId} did not end`)
}

/** Moves the clock to the expiry of the run's lease, if it holds one. */
function expire(world: Setting, runId: string) {
  const expiresAt = readRecord(world.db, runId)?.lease?.expiresAt
  if (expiresAt !== undefined) world.clock.set(Math.max(world.clock.now(), expiresAt))
}

function exchangesOf(world: Setting): { readonly runId: string }[] {
  return JSON.parse(world.db.conversations.get(THREAD) ?? '[]')
}

function recordedRuns(world: Setting): string[] {
  const { records }: { records: readonly ApprovalRecord[] } = JSON.parse(world.db.approvals)
  return records.map((record) => record.runId)
}

/** Where a process stopped, for assertion messages. */
const stoppedAt = (proc: Proc, label: string) => {
  const last = proc.process.boundaries.at(-1)
  return `${label} (${last?.side} ${last?.port})`
}

const modelSaw = (world: Setting, text: string) =>
  world.world.requests.some((request) => JSON.stringify(request.messages).includes(text))

/** The first process of the plain or interrupting scenario: the run, and its recording. */
async function firstProcess(world: Setting, stop?: Stop) {
  const proc = processIn(world, stop)
  const { runId, run } = newRun(world, proc)
  const halted = await untilEndOrHalt(run, proc.process)
  if (!halted && world.publishNeedsApproval) {
    const recorded = proc.desk.record(interruptsOf(run.events), RECORDING)
    const late = await Promise.race([
      recorded.then(() => false),
      proc.process.halted.then(() => true),
    ])
    return { proc, runId, run, halted: late }
  }
  return { proc, runId, run, halted }
}

/** The boundaries of an uncrashed first process, and the uncrashed usage. */
async function uncrashed(publishNeedsApproval: boolean) {
  const world = setting(publishNeedsApproval)
  const first = await firstProcess(world)
  expect(first.halted).toBe(false)
  const second = processIn(world)
  const end = await recover(world, second, first.runId, 'approved')
  expect(end.outcome).toEqual(UNCRASHED)
  return {
    boundaries: first.proc.process.boundaries,
    usage: summedUsage(world.executions),
    world,
  }
}

/** Every command type the plain scenario issues but `emit` (FR-KP1). */
const COMMANDS = [
  'call-model',
  'consult',
  'run-tools',
  'load-conversation',
  'append-conversation',
  'save',
] as const

/** The boundaries hold each of `commands`, and the before and after of each of `points`. */
function expectKillPoints(
  boundaries: Process['boundaries'],
  points: readonly string[],
  commands: readonly (typeof COMMANDS)[number][] = [],
) {
  const issued = new Set(boundaries.map((boundary) => boundary.command))
  for (const command of commands) expect(issued.has(command), command).toBe(true)
  for (const port of points) {
    for (const side of ['before', 'after'] as const) {
      expect(
        boundaries.some((boundary) => boundary.port === port && boundary.side === side),
        `${side} ${port}`,
      ).toBe(true)
    }
  }
}

describe('kill points (outer checks)', () => {
  it("FR-KP1: given the scenario with the harness and a desk with runs; N the number of boundaries of the uncrashed run, when for each n from 1 to N, killAt(n) kills the first process, the clock passes expiresAt, and a second process acts on desk.resumeOptions as ADR 0008, section 11, says, answering any unknown-outcome request approved (one sweep) or denied (another), then every command type the scenario issues but emit, and the before and after boundaries of every save and of publish's execute, are among the kill points; for every n: at most one effect per key; publish.execute at most once, or twice only after an approved unknown-outcome request; one exchange for the run; the outcome equals the uncrashed outcome, read from the recovered run's terminal event, from RunEnd when resumeOptions answered ended (nothing runs then), or from the restarted run when it answered missing (no effect had happened); with a denied unknown outcome the run still ends end after a model request holding tool_outcome_unknown; the usage summed over all executions' usage events is at least the uncrashed run's and estimated exactly when a model call was lost; the record ends ended; denyNetwork records 0 attempts", async () => {
    const reference = await uncrashed(false)
    const saves = ['created', 'model', 'reply', 'begin', 'settle', 'end'].map(
      (point) => `save:${point}`,
    )
    expectKillPoints(reference.boundaries, [...saves, 'execute:publish'], COMMANDS)
    const N = reference.boundaries.length

    for (const sweep of ['approved', 'denied'] as const) {
      for (let n = 1; n <= N; n++) {
        const world = setting()
        const first = await firstProcess(world, { kind: 'kill', at: n })
        expect(first.halted, `n = ${n}`).toBe(true)
        const before = readRecord(world.db, first.runId)
        const effectsAtKill = world.world.published.length + world.world.sent.length
        expire(world, first.runId)
        const second = processIn(world)
        const end = await recover(world, second, first.runId, sweep)
        const at = stoppedAt(first.proc, `${sweep}, n = ${n}`)

        expect(end.outcome, at).toEqual(UNCRASHED)
        if (end.read === 'restarted') {
          expect(before, at).toBeUndefined()
          expect(effectsAtKill, at).toBe(0)
        }
        if (end.read === 'ended') expect(world.executions, at).toHaveLength(1)
        expect([...world.world.effects], at).toEqual([`${end.runId}:1:2`])
        expect(world.world.published.length, at).toBeLessThanOrEqual(1 + world.unknown.approved)
        expect(new Set(world.world.published).size, at).toBe(
          Math.min(1, world.world.published.length),
        )
        expect(
          exchangesOf(world).map((exchange) => exchange.runId),
          at,
        ).toEqual([end.runId])
        if (world.unknown.denied > 0) expect(modelSaw(world, 'tool_outcome_unknown'), at).toBe(true)
        const usage = summedUsage(world.executions)
        expect(usage.inputTokens, at).toBeGreaterThanOrEqual(reference.usage.inputTokens)
        expect(usage.outputTokens, at).toBeGreaterThanOrEqual(reference.usage.outputTokens)
        const lost = before?.status === 'running' && before.state.saved?.point === 'model'
        expect(usage.estimated === true, at).toBe(lost)
        expect(readRecord(world.db, end.runId)?.status, at).toBe('ended')
      }
    }
  })

  it("FR-KP4: given the interrupting variant (publish needs approval) with the harness, when for each kill point of the first process, before and after the interrupt save and before and after the recording, the second process acts on resumeOptions, then when the interrupt was saved but not recorded, resumeOptions answers unrecorded with the run's requests; once recorded and answered approved, the run ends with the uncrashed outcome and publish.execute ran once. No request was resumed as denied without a human answer", async () => {
    const reference = await uncrashed(true)
    expectKillPoints(reference.boundaries, ['save:interrupt', 'approvals.put'])
    const N = reference.boundaries.length

    for (let n = 1; n <= N; n++) {
      const world = setting(true)
      const first = await firstProcess(world, { kind: 'kill', at: n })
      const at = stoppedAt(first.proc, `n = ${n}`)
      expect(first.halted, at).toBe(true)
      const before = readRecord(world.db, first.runId)
      const recorded = recordedRuns(world).includes(first.runId)
      expire(world, first.runId)
      const second = processIn(world)
      if (before?.status === 'interrupted' && !recorded) {
        const read = await second.desk.resumeOptions(first.runId, { agent: AGENT })
        expect(read, at).toMatchObject({ ready: false, reason: 'unrecorded' })
        const asked = 'requests' in read ? read.requests : []
        expect(
          asked.map((event) => event.request.requestId),
          at,
        ).toEqual(before.state.approvals.map((request) => request.requestId))
      }
      const end = await recover(world, second, first.runId, 'approved')
      expect(end.outcome, at).toEqual(UNCRASHED)
      expect(world.world.published, at).toHaveLength(1)
      expect(modelSaw(world, '"code":"denied"'), at).toBe(false)
      expect(exchangesOf(world), at).toHaveLength(1)
    }
  })

  it("FR-KP5: given the scenario with the harness, when for each boundary n, pauseAt(n) pauses the first process (that call and every later port call of it); the clock passes the expiresAt of its last applied save; the second process acts on desk.resumeOptions as in FR-KP1, answering unknown-outcome requests approved (one sweep) or denied (another), and runs to its end; then the first process wakes, then paused before its created save was applied: two independent runs, at most one effect per key and one exchange per runId. Paused after its end save was applied: the woken process ends with the same outcome and saves nothing. Otherwise: the woken process ends with run.error lease_lost and saves nothing more; the fake service holds at most one effect per key; publish.execute ran at most once without an approved unknown-outcome request; the conversation holds one exchange; the record holds the second process's RunEnd", async () => {
    const N = (await uncrashed(false)).boundaries.length

    for (const sweep of ['approved', 'denied'] as const) {
      for (let n = 1; n <= N; n++) {
        const world = setting()
        const first = await firstProcess(world, { kind: 'pause', at: n })
        const at = stoppedAt(first.proc, `${sweep}, n = ${n}`)
        expect(first.halted, at).toBe(true)
        const before = readRecord(world.db, first.runId)
        expire(world, first.runId)
        const second = processIn(world)
        const end = await recover(world, second, first.runId, sweep)
        expect(end.outcome, at).toEqual(UNCRASHED)
        const settled = world.db.runs.get(end.runId)
        const saves = () =>
          first.proc.process.boundaries.filter(
            (boundary) => boundary.command === 'save' && boundary.side === 'before',
          ).length
        const savesBeforeWaking = saves()

        first.proc.process.wake()
        const woken = await first.run.done
        const exchanges = exchangesOf(world)

        if (before === undefined) {
          expect(end.read, at).toBe('restarted')
          expect(outcomeOf(woken), at).toEqual(UNCRASHED)
          expect([...world.world.effects].sort(), at).toEqual(
            [`${first.runId}:1:2`, `${end.runId}:1:2`].sort(),
          )
          expect(new Set(world.world.published).size, at).toBe(world.world.published.length)
          expect(exchanges.map((exchange) => exchange.runId).sort(), at).toEqual(
            [first.runId, end.runId].sort(),
          )
        } else if (before.status === 'ended') {
          expect(end.read, at).toBe('ended')
          expect(outcomeOf(woken), at).toEqual(UNCRASHED)
          expect(world.db.runs.get(end.runId), at).toBe(settled)
          expect(saves(), at).toBe(savesBeforeWaking)
        } else {
          expect(outcomeOf(woken), at).toEqual({
            error: expect.objectContaining({ code: 'lease_lost' }),
          })
          expect(world.db.runs.get(end.runId), at).toBe(settled)
          expect([...world.world.effects], at).toEqual([`${end.runId}:1:2`])
          expect(world.world.published.length, at).toBeLessThanOrEqual(1 + world.unknown.approved)
          expect(
            exchanges.map((exchange) => exchange.runId),
            at,
          ).toEqual([end.runId])
          expect(readRecord(world.db, end.runId)?.end, at).toEqual(UNCRASHED)
        }
      }
    }
  })

  it("FR-LS1: given the resumed variant: publish needs approval; the run interrupts, is answered approved and resumed through a desk with runs; the harness, when for each kill point n of the resumed execution, the first process is killed; a second process calls desk.resumeOptions with the clock before expiresAt, then at expiresAt, and acts on the answer, then when the end save had been applied, both answers are ended, with the uncrashed outcome, and nothing runs. Otherwise the answer before expiresAt is { ready: false, reason: 'claimed' }; at expiresAt it is ready, with a lease whose owner is a new IdGen id and whose version is one more; the run ends with the uncrashed outcome, publish.execute having run at most once per approval; a further resumeOptions gives ended", async () => {
    /** The run interrupted for publish's approval, recorded and answered approved. */
    async function approvedRun() {
      const world = setting(true)
      const first = await firstProcess(world)
      expect(first.halted).toBe(false)
      const helper = processIn(world)
      const read = await helper.desk.resumeOptions(first.runId, { agent: AGENT })
      await answer(world, helper, 'pending' in read ? read.pending : [], 'approved')
      return { world, runId: first.runId }
    }
    /** Resumes it in a new process; `offset` counts the boundaries of `resumeOptions`. */
    async function resumeIn(world: Setting, runId: string, stop?: Stop) {
      const proc = processIn(world, stop)
      const ready = await proc.desk.resumeOptions(runId, { agent: AGENT })
      if (!ready.ready) throw new Error(`the approved run ${runId} is not ready`)
      const offset = proc.process.boundaries.length
      const run = consume(
        proc.agent.run(undefined, {
          resume: ready.resume,
          approvals: ready.approvals,
          durable: proc.process.durable(ready.durable),
          conversation: { store: proc.process.conversations },
        }),
      )
      world.executions.push(run.events)
      return { proc, run, offset }
    }

    const reference = await approvedRun()
    const uncrashedResume = await resumeIn(reference.world, reference.runId)
    expect(outcomeOf(await uncrashedResume.run.done)).toEqual(UNCRASHED)
    const { offset } = uncrashedResume
    const N = uncrashedResume.proc.process.boundaries.length - offset

    for (let n = 1; n <= N; n++) {
      const { world, runId } = await approvedRun()
      const { proc, run: execution } = await resumeIn(world, runId, {
        kind: 'kill',
        at: offset + n,
      })
      const at = stoppedAt(proc, `n = ${n}`)
      expect(await untilEndOrHalt(execution, proc.process), at).toBe(true)
      const before = readRecord(world.db, runId)
      const second = processIn(world)
      if (before?.status === 'ended') {
        const executions = world.executions.length
        world.clock.set(world.clock.now() + LEASE_MS - 1)
        expect(await second.desk.resumeOptions(runId, { agent: AGENT }), at).toMatchObject({
          ready: false,
          reason: 'ended',
          end: UNCRASHED,
        })
        world.clock.set(world.clock.now() + LEASE_MS)
        expect(await second.desk.resumeOptions(runId, { agent: AGENT }), at).toMatchObject({
          ready: false,
          reason: 'ended',
          end: UNCRASHED,
        })
        expect(world.world.published, at).toHaveLength(1)
        expect(world.executions, at).toHaveLength(executions)
        continue
      }
      const expiresAt = before?.lease?.expiresAt ?? Number.NaN
      world.clock.set(expiresAt - 1)
      expect(await second.desk.resumeOptions(runId, { agent: AGENT }), at).toEqual({
        ready: false,
        reason: 'claimed',
      })
      world.clock.set(expiresAt)
      const taken = await second.desk.resumeOptions(runId, { agent: AGENT })
      expect(taken.ready, at).toBe(true)
      const lease = readRecord(world.db, runId)?.lease
      expect(lease?.owner, at).toMatch(new RegExp(`^p${second.number}-lease-\\d+$`))
      expect(readRecord(world.db, runId)?.version, at).toBe((before?.version ?? 0) + 1)
      if (!taken.ready) continue
      const recovery = consume(
        second.agent.run(undefined, {
          resume: taken.resume,
          approvals: taken.approvals,
          durable: second.process.durable(taken.durable),
          conversation: { store: second.process.conversations },
        }),
      )
      world.executions.push(recovery.events)
      const events = await recovery.done
      const asked = interruptsOf(events)
      let outcome: Awaited<ReturnType<typeof recover>>['outcome'] = outcomeOf(events)
      if (asked.length > 0) {
        await second.desk.record(asked, RECORDING)
        await answer(world, second, requestsAsRecords(asked), 'approved')
        outcome = (await recover(world, second, runId, 'approved')).outcome
      }
      expect(outcome, at).toEqual(UNCRASHED)
      expect(world.world.published.length, at).toBeLessThanOrEqual(1 + world.unknown.approved)
      expect(await second.desk.resumeOptions(runId, { agent: AGENT }), at).toMatchObject({
        ready: false,
        reason: 'ended',
      })
    }
  })
})
