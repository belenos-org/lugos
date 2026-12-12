// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// One process of the campaign: `<runtime> app.ts <mode> <storage> <folder> <options as JSON>`.
// It opens its own stores on `<folder>/store` and logs in `<folder>`; campaign.ts starts it.
// - drive: takes a run with an approval and an outside effect to its end, or dies on the way;
// - resume: with seven others, tries once to resume an answered run;
// - answer: with five others, answers the same requests;
// - history: with four others, random operations on three records, written to a common log;
// - churn: creates and deletes its own records again and again, under the same ids;
// - sweep: purges every mark until the others have finished.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AgentEvent,
  type ApprovalRecord,
  type ApprovalStore,
  defineAgent,
  type ModelPort,
  type RunRecord,
  type RunStore,
  type SerializedRunState,
  type Tool,
} from '@lugos/core'
import { createApprovals } from '@lugos/hitl'
import { seededRandom } from '@lugos/testing'
import { openStores, StoreBusy, StoreUnknownOutcome } from '../../src/index.ts'
import type { Answer, Asked } from './linearizable.ts'
import { storageOf } from './storages.ts'

/**
 * Where `drive` dies: before or after its n-th change, in the first write in place from the n-th on,
 * or around the outside effect.
 */
export type Kill = {
  readonly when: 'before' | 'after' | 'during' | 'before effect' | 'after effect'
  readonly at: number
}
export type Options = {
  /** Whether the outside service honours idempotency keys. */
  readonly keys?: boolean
  readonly kill?: Kill
  /** Stops once the request is answered. */
  readonly untilAnswered?: boolean
  readonly leaseMs?: number
  readonly worker?: number
  readonly workers?: number
  readonly seeds?: readonly number[]
  readonly rounds?: number
}

const [mode = '', name = '', folder = '', given = '{}'] = process.argv.slice(2)
const options: Options = JSON.parse(given)
const RUN = 'run-0'
const at = (file: string) => join(folder, file)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const linesOf = (file: string) =>
  existsSync(at(file)) ? readFileSync(at(file), 'utf8').split('\n').filter(Boolean) : []
const say = (file: string, line: string) => appendFileSync(at(file), `${line}\n`)
const die = () => {
  process.kill(process.pid, 'SIGKILL')
  for (;;) {}
}
/** Waits until `count` processes said the same. */
async function together(file: string, count: number): Promise<void> {
  say(file, String(process.pid))
  for (let turn = 0; linesOf(file).length < count; turn++) {
    if (turn === 20_000) throw new Error(`${file}: ${linesOf(file).length} of ${count} processes`)
    await pause(1)
  }
}

let changes = 0
const storage = storageOf(name, at('store'), () => {
  if (options.kill?.when === 'during' && changes >= options.kill.at) die()
})
const stores = openStores(storage)

/** Counts a change of the stores, and dies just before or just after the chosen one. */
async function counted<Result>(change: () => Promise<Result>): Promise<Result> {
  if (changes++ === 0) say('began', '')
  const here = changes === options.kill?.at
  if (here && options.kill?.when === 'before') die()
  const result = await change()
  if (here && options.kill?.when === 'after') die()
  return result
}
const runs: RunStore = {
  load: stores.runs.load,
  create: (record) => counted(() => stores.runs.create(record)),
  acquire: (id, version, lease, now) => counted(() => stores.runs.acquire(id, version, lease, now)),
  write: (id, lease, update) => counted(() => stores.runs.write(id, lease, update)),
}
const approvals: ApprovalStore = {
  ...stores.approvals,
  put: (record) => counted(() => stores.approvals.put(record)),
  answer: (id, version, update) => counted(() => stores.approvals.answer(id, version, update)),
}

/** The outside service: its log is the only witness of an effect. */
const createTicket: Tool = {
  name: 'create_ticket',
  description: 'Opens a ticket.',
  inputSchema: { type: 'object' },
  effect: 'external',
  needsApproval: true,
  idempotent: options.keys === true,
  async execute(_input, { idempotencyKey = '' }) {
    if (options.kill?.when === 'before effect') die()
    if (!(options.keys && linesOf('service.log').includes(idempotencyKey))) {
      say('service.log', idempotencyKey)
    }
    if (options.kill?.when === 'after effect') die()
    return 'T-1'
  },
}
const model: ModelPort = {
  id: 'scripted:model',
  async *stream({ messages }) {
    const done = messages.some(({ role }) => role === 'tool')
    if (done) yield { type: 'text-delta', delta: 'Done.' }
    else yield { type: 'tool-call', callId: 'c1', name: 'create_ticket', input: '{}' }
    yield { type: 'finish', finishReason: { unified: done ? 'stop' : 'tool-calls' } }
  },
}
const ids = { next: () => crypto.randomUUID() }
const desk = createApprovals({
  store: approvals,
  clock: { now: () => Date.now() },
  runs: { store: runs, ids, leaseMs: options.leaseMs ?? 300 },
})
const agentFor = (runId?: string) => {
  let first = runId
  const next = () => {
    const id = first ?? ids.next()
    first = undefined
    return id
  }
  return defineAgent({
    name: 'desk',
    model,
    tools: [createTicket],
    budget: { maxSteps: 6 },
    ids: { next },
  })
}
const ASKED = { assignees: ['ana'], ttlMs: 1e9 }
async function consume(run: AsyncIterable<AgentEvent>): Promise<void> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  if (events.some(({ type }) => type === 'interrupt')) await desk.record(events, ASKED)
}

async function drive(): Promise<void> {
  for (let turn = 0; turn < 200; turn++) {
    const state = await desk.resumeOptions(RUN)
    if (state.ready) {
      const { resume, approvals, durable } = state
      await consume(agentFor().run(undefined, { resume, approvals, durable }))
    } else if ('pending' in state) {
      for (const { requestId, outcomeUnknown } of await desk.queue({ assignee: 'ana' })) {
        // Asked about an unknown outcome, the person looks at the service first.
        const done = outcomeUnknown !== undefined && linesOf('service.log').length > 0
        const said = await desk.answer(requestId, {
          actor: 'ana',
          answer: done ? 'denied' : 'approved',
        })
        if (said.kind === 'ok') say('answers.log', JSON.stringify([requestId, said.record.status]))
      }
      if (options.untilAnswered) return
    } else if (state.reason === 'missing') {
      await consume(agentFor(RUN).run('Open a ticket.', { durable: desk.durableRun() }))
    } else if (state.reason === 'unrecorded') await desk.record(state.requests, ASKED)
    else if (state.reason === 'claimed') await pause(30)
    else return say('changes', String(changes))
  }
  throw new Error('the run never ended')
}

async function resumeOnce(): Promise<void> {
  await together('ready', options.workers ?? 0)
  const state = await desk.resumeOptions(RUN)
  say('winners.log', state.ready ? 'won' : 'reason' in state ? state.reason : 'pending')
  if (!state.ready) return
  const { resume, approvals, durable } = state
  await consume(agentFor().run(undefined, { resume, approvals, durable }))
}

async function answerAll(): Promise<void> {
  const worker = options.worker ?? 0
  await together('ready', options.workers ?? 0)
  for (const requestId of linesOf('requests')) {
    const status = worker % 2 ? 'approved' : 'denied'
    const said = await stores.approvals.answer(requestId, 0, { status, answeredBy: `p${worker}` })
    if (said.kind === 'ok') say('winners.log', JSON.stringify([requestId, `p${worker}`]))
  }
}

const stateAt = (runId: string, step: number): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'history',
  messages: [],
  step,
  usage: { inputTokens: 0, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})
const viewRun = ({ version, status, lease, state, journal }: RunRecord) => ({
  version,
  status,
  owner: lease?.owner ?? '',
  expires: lease?.expiresAt ?? 0,
  step: state.step,
  journal: Object.fromEntries(journal.map(({ key, attempt = '' }) => [key, attempt])),
})
const viewRequest = ({ version, status, toolName = '', answeredBy = '' }: ApprovalRecord) => ({
  version,
  status,
  by: toolName,
  answeredBy,
})

async function history(seed: number): Promise<void> {
  const worker = options.worker ?? 0
  const random = seededRandom(seed * 1_000 + worker)
  const id = `history-${seed}`
  const owner = `o${worker}`
  await together(`${seed}.ready`, options.workers ?? 0)
  const known = { run: 0, approval: 0, state: 0 }
  const ask = async (who: string, asked: Asked): Promise<Answer> => {
    const { on, op } = asked
    if (on === 'run') {
      if (op === 'create') {
        const lease = { owner, expiresAt: asked.expires }
        const record = {
          runId: id,
          state: stateAt(id, 0),
          status: 'running',
          version: 0,
          lease,
          journal: [],
        } as const
        return stores.runs.create(record)
      }
      if (op === 'load') {
        const record = await stores.runs.load(id)
        return record ? { kind: 'ok', held: viewRun(record) } : { kind: 'missing' }
      }
      if (op === 'acquire') {
        const said = await stores.runs.acquire(
          id,
          asked.version,
          { owner, expiresAt: asked.expires },
          asked.now,
        )
        return said.kind === 'missing' ? said : { kind: said.kind, held: viewRun(said.record) }
      }
      const { version, key, step, status, expires } = asked
      return stores.runs.write(
        id,
        { owner, version },
        {
          expiresAt: expires === 0 ? null : expires,
          ...(key !== '' && { entry: { key, attempt: who } }),
          ...(step > 0 && { state: stateAt(id, step) }),
          ...(status !== '' && { status }),
        },
      )
    }
    if (on === 'approval') {
      if (op === 'get') {
        const record = await stores.approvals.get(id)
        return record ? { kind: 'ok', held: viewRequest(record) } : { kind: 'missing' }
      }
      const said =
        op === 'put'
          ? await stores.approvals.put({
              requestId: id,
              runId: id,
              toolName: who,
              assignees: ['ana'],
              createdAt: 1,
              expiresAt: 2,
              status: 'pending',
              version: 0,
            })
          : await stores.approvals.answer(id, asked.version, {
              status: asked.status,
              answeredBy: who,
            })
      return said.kind === 'missing' ? said : { kind: said.kind, held: viewRequest(said.record) }
    }
    if (op === 'save') {
      await stores.approvals.saveRun(id, stateAt(id, asked.step))
      return { kind: 'ok' }
    }
    if (op === 'load') {
      const run = await stores.approvals.loadRun(id)
      return run
        ? { kind: 'ok', held: { version: run.version, claimed: run.claimed, step: run.state.step } }
        : { kind: 'missing' }
    }
    const said = await stores.approvals.claimRun(id, asked.version)
    if (said.kind === 'missing') return said
    const { version, claimed, state } = said.run
    return { kind: said.kind, held: { version, claimed, step: state.step } }
  }

  for (let turn = 0; turn < 24; turn++) {
    const who = `${worker}.${turn}`
    const step = worker * 100 + turn + 1
    const now = turn * 10 + random.int(0, 20)
    const late = random.int(0, 9) === 0
    const version = (held: number) => (late ? Math.max(0, held - 1) : held)
    const draw = random.int(0, 9)
    const on = turn === 0 ? 'run' : random.pick(['run', 'run', 'approval', 'state'] as const)
    let asked: Asked
    if (on === 'run') {
      const expires = now + 15
      if (turn === 0) asked = { on, op: 'create', owner, expires }
      else if (draw < 3) asked = { on, op: 'load' }
      else if (draw < 6)
        asked = { on, op: 'acquire', version: version(known.run), owner, expires, now }
      else {
        // A journal entry, a state, or both; one in four releases the lease, one in thirty ends the run.
        const what = random.int(0, 2)
        asked = {
          on,
          op: 'write',
          version: version(known.run),
          owner,
          expires: random.int(0, 3) === 0 ? 0 : expires,
          key: what === 0 ? '' : `k${random.int(0, 3)}`,
          step: what === 1 ? 0 : step,
          status: random.pick(['', '', '', 'interrupted'] as const),
        }
        if (random.int(0, 29) === 0) asked = { ...asked, status: 'ended' }
      }
    } else if (on === 'approval') {
      if (draw < 3) asked = { on, op: 'put' }
      else if (draw < 6) asked = { on, op: 'get' }
      else
        asked = {
          on,
          op: 'answer',
          version: version(known.approval),
          status: random.pick(['approved', 'denied'] as const),
        }
    } else if (draw < 3) asked = { on, op: 'save', step }
    else if (draw < 6) asked = { on, op: 'load' }
    else asked = { on, op: 'claim', version: version(known.state) }

    if (random.int(0, 1) === 0) await pause(random.int(0, 3))
    say(`${seed}.log`, JSON.stringify({ who, ...asked }))
    const answer = await ask(who, asked).catch((error): Answer => {
      if (error instanceof StoreUnknownOutcome) return { kind: 'unknown' }
      if (error instanceof StoreBusy) return { kind: 'busy' }
      return { kind: `threw ${error}` }
    })
    say(`${seed}.log`, JSON.stringify({ who, ...answer }))
    if (answer.held !== undefined) known[on] = answer.held.version
  }
}

/** Two of the four processes churn, the two others sweep. */
async function churn(): Promise<void> {
  await together('ready', options.workers ?? 0)
  const index = { status: 'open', labels: {}, createdAt: 1, updatedAt: 1 }
  for (let turn = 0; turn < (options.rounds ?? 0) * 5; turn++) {
    const key = { kind: 'note', id: `${options.worker}-${turn % 5}` }
    const textIn = async () => {
      const held = await storage.read(key)
      return { revision: held?.revision ?? 0, text: held && 'body' in held ? held.body : '' }
    }
    const { revision, text } = await textIn()
    const deletes = text !== ''
    const next = deletes ? '' : JSON.stringify({ record: { status: String(turn) } })
    const said = await (deletes
      ? storage.delete(key, revision, 1)
      : storage.replace(key, revision, next, index))
    // A sweep purged the mark since it was read: nobody else changes this record.
    if (said === 'moved' && !deletes && revision > 0) continue
    const found = (await textIn()).text
    if (said === 'moved' || found !== next) {
      say('wrong.log', `${key.id}: ${said} from ${revision}, then read ${found}, not ${next}`)
    }
    const what = deletes ? 'deleted' : revision > 0 ? 'over a mark' : 'created'
    say('done.log', JSON.stringify([key.id, what, deletes ? 'absent' : String(turn)]))
  }
}

async function sweep(): Promise<void> {
  await together('ready', options.workers ?? 0)
  let count = 0
  while (linesOf('churned').length < 2) {
    count += await storage.purgeMarks('note', 2)
    await pause(0)
  }
  say('purged', String(count))
}

if (mode === 'drive') await drive()
else if (mode === 'resume') await resumeOnce()
else if (mode === 'churn') await churn().finally(() => say('churned', String(options.worker)))
else if (mode === 'sweep') await sweep()
else if (mode === 'answer') await answerAll()
else if (mode === 'history') for (const seed of options.seeds ?? []) await history(seed)
else throw new Error(`no mode named ${mode}`)
