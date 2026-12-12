// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Random histories of one run (ADR 0030, section 5): crashes at any boundary, rights that change,
// hooks that change their mind, edits, forms, denials, authorizations that lapse while a run waits
// for its human, for another call or for the rights service, reasons rewritten by the application,
// tools that throw after their effect, and later deployments whose tools ask or validate more, cannot
// validate, are gone, become `read` or become the end tool. Each history is judged by a small model
// that reads the outside logs only: the effects, the answers of the rights service, those of the
// hook and of the human, and what the model read.
import {
  type ApprovalRecord,
  type Decision,
  type JournalEntry,
  type JsonValue,
  type Tool,
  toolContent,
  toolError,
} from '@lugos/core'
import { seededRandom } from '@lugos/testing'
import {
  type Call,
  FORM,
  type Given,
  LEASE,
  type Right,
  rightsLab,
  type ToolName,
} from './rights.ts'

const TOOLS: readonly ToolName[] = [
  ...(['ticket', 'pay', 'look', 'form', 'ask', 'twice', 'free', 'again'] as const),
]
const PARTIES = {
  agent: { kind: 'agent', subject: 'agent-1' },
  user: { kind: 'user', issuer: 'https://id.example.org', subject: 'user-1' },
} as const
const RIGHTS: readonly Right[] = ['allow', 'allow', 'refuse', 'down', 'odd']
/** How a run ends when its end tool gave no output: the scripted model then answers with a text. */
const ENDLESS = 'tool_call_missing'
const UNKNOWN = 'tool_outcome_unknown'
const REFUSALS: readonly unknown[] = ['denied', UNKNOWN]
/** What the model reads of a saved outcome: its value or its code. */
const wordOf = (outcome: NonNullable<JournalEntry['outcome']>) =>
  'value' in outcome ? outcome.value : 'code' in outcome ? outcome.code : 'tool_failed'
const issues = [{ message: 'no longer valid' }]
const strict: NonNullable<Tool['validate']> = {
  '~standard': { version: 1, vendor: 'test', validate: () => ({ issues }) },
}

const broken: NonNullable<Tool['validate']> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate() {
      throw new TypeError('no such column')
    },
  },
}
/** The codes a tool may return itself; the last two leave the outcome open. */
const CODES = [
  ...(['denied', 'input_invalid', 'unknown_tool', 'tool_not_offered'] as const),
  ...(['tool_timeout', 'output_invalid'] as const),
]
/** What a tool may give after its effect, in place of its usual value. */
const GIVES: readonly (() => unknown)[] = [
  () => {
    throw new Error('key already used')
  },
  () => toolError('tool_failed', 'key already used'),
  ...CODES.map((code) => () => toolError(code, 'said the service')),
  () => toolContent([{ type: 'image', data: 'aGk=', mediaType: 'image/png' }], 'shown'),
]
/** The words about a call that says nothing of an earlier start: it never had one. */
const EARLY: readonly unknown[] = [
  ...(['input_invalid', 'unknown_tool', 'tool_not_offered', 'tool_failed'] as const),
]

/** What the human answered about one request of a call. */
type Answered = {
  readonly requestId: string
  readonly callId: string
  readonly unknown: boolean
  readonly given: Given
}

/** What a tool gave, without the edited input the model reads beside it. */
const unwrapped = (value: unknown) =>
  value !== null && typeof value === 'object' && 'output' in value ? value.output : value

/**
 * Plays the history of `seed` and returns the guarantees it breaks, none when all hold.
 */
export async function rightHistory(seed: number): Promise<readonly string[]> {
  const { next, int, pick } = seededRandom(seed)
  const below = (n: number) => int(0, n - 1)
  const often = (p: number) => next() < p
  const calls = Array.from({ length: 1 + below(3) }, (_, at): Call => [`c${at + 1}`, pick(TOOLS)])
  const durable = often(0.85)
  const hooked = often(0.4)
  let wild = true
  const answers: Answered[] = []
  /** The calls the hook refused. */
  const refused = new Set<string>()
  const late: string[] = []
  const decide = (): Decision => {
    if (!wild || often(0.5)) return { kind: 'proceed' }
    if (often(0.5)) return { kind: 'interrupt', reason: 'quota' }
    return { kind: 'deny', reason: 'quota' }
  }
  const parallel = 1 + below(3)
  const lab = rightsLab({
    calls,
    durable,
    parties: PARTIES,
    parallel,
    reworded: often(0.3),
    ...(often(0.2) && {
      beforeModel: () =>
        wild && often(0.4) ? { kind: 'interrupt', reason: 'look' } : { kind: 'proceed' },
    }),
    ...(hooked && {
      beforeTool(callId) {
        const decision = decide()
        if (decision.kind === 'deny') refused.add(callId)
        return decision
      },
    }),
  })
  lab.rights.all = async (): Promise<Right> => {
    // One call at a time: another one that has started may well run past its own authorization.
    if (wild && parallel === 1 && often(0.4)) lab.clock.set(lab.clock.now() + LEASE / 4)
    return wild ? pick(RIGHTS) : 'allow'
  }
  /** The tools that validate more since a later deployment. */
  const stricter = new Set<string>()
  /** The tools that are `read` since a later deployment. */
  const harmlessTools = new Set<string>(['look'])
  const giving = new Set<string>()
  const changeResult = () => {
    const [, name] = pick(calls)
    if (!often(0.2)) return
    giving.add(name)
    lab.gives[name] = pick(GIVES)
  }
  changeResult()
  const deploy = () => {
    changeResult()
    if (often(0.3)) lab.deployed.ask = { ...lab.deployed.ask, elicitation: () => FORM }
    const [, name] = pick(calls)
    if (often(0.1) && !stricter.has(name)) {
      stricter.add(name)
      lab.deployed[name] = { ...lab.deployed[name], validate: often(0.5) ? strict : broken }
    }
    if (often(0.1)) lab.gone.add(name)
    if (often(0.1)) {
      harmlessTools.add(name)
      lab.deployed[name] = { ...lab.deployed[name], effect: 'read' }
    }
    if (often(0.05)) lab.ending.tool = name
  }

  const answerTo = (record: ApprovalRecord): Given => {
    const { requestId, callId = '', elicitation, outcomeUnknown } = record
    const unknown = outcomeUnknown !== undefined
    const answer = ((): Given => {
      if (wild && often(0.25)) return { answer: 'denied' }
      const validUntil = lab.clock.now() + pick([LEASE / 2, LEASE + LEASE / 8, 1e8])
      const authorization = { type: 'grant', reference: `g-${answers.length}`, validUntil }
      const approver = { kind: 'user', subject: `approver-${answers.length}` } as const
      const by = wild && often(0.5) && { approver, authorization }
      if (elicitation) return { answer: 'approved', content: { n: below(9) }, ...by }
      const edit = wild && !unknown && callId !== '' && often(0.4) && { input: { n: 2 + below(9) } }
      return { answer: 'approved', ...edit, ...by }
    })()
    answers.push({ requestId, callId, unknown, given: answer })
    return answer
  }
  /** What a call must run with: the last edit, whatever lapsed or crashed since. */
  const inputOf = (callId: string): JsonValue =>
    answers.reduce<JsonValue>(
      (input, each) =>
        each.callId === callId && each.given.answer === 'approved'
          ? (each.given.input ?? input)
          : input,
      { n: 1 },
    )
  let seen = 0
  const problems: string[] = []
  const tell = (problem: string) => problems.push(`seed ${seed}: ${problem}`)
  /** Judges the effects of the last process. */
  const judge = () => {
    for (const { callId, input, approval, at } of lab.effects.slice(seen)) {
      const until = approval?.authorization?.validUntil
      if (until !== undefined && until <= at) late.push(callId)
      if (approval !== undefined) {
        const { approver, authorization } =
          answers.find(({ requestId }) => requestId === approval.requestId)?.given ?? {}
        const told = [approval.approver, approval.authorization, approval.parties]
        const expected = [approver, authorization, durable ? PARTIES : undefined]
        if (JSON.stringify(told) !== JSON.stringify(expected)) {
          tell(`${callId} received ${JSON.stringify(told)}`)
        }
      }
      if (JSON.stringify(input) !== JSON.stringify(inputOf(callId))) {
        tell(`${callId} ran with ${JSON.stringify(input)}`)
      }
    }
    seen = lab.effects.length
  }
  const boundary = () => (durable && often(0.6) ? below(14) : undefined)

  let { end } = await lab.start(boundary())
  judge()
  for (let round = 0; round < 24 && lab.runId() !== ''; round++) {
    if (['end', 'ended', 'denied', 'claimed', 'missing', ENDLESS].includes(end)) break
    wild = round < 8 && wild && often(0.9)
    await lab.answer(answerTo)
    if (wild) deploy()
    end = (await lab.resume(wild ? boundary() : undefined)).end
    judge()
  }
  // Without a run store, nothing recovers a killed run; a denied step ends the run.
  const over = ['end', 'ended', 'denied', ENDLESS].includes(end) || lab.runId() === ''
  if (!over) tell(`the run never ended: ${end}`)

  const reads = lab.read.map((batch) => JSON.stringify(batch))
  if (new Set(reads).size > 1) tell(`the model read two batches: ${reads.join(' ')}`)
  const journal = (await lab.records.load(lab.runId()))?.journal ?? []
  for (const [index, [callId, name]] of calls.entries()) {
    const mine = lab.effects.filter((effect) => effect.callId === callId)
    const checks = lab.checks.filter(({ request }) => request.callId === callId)
    const human = answers.filter((each) => each.callId === callId)
    const said = (answer: Given['answer']) => human.filter(({ given }) => given.answer === answer)
    const result = unwrapped(lab.read[0]?.[index])
    const what = `${callId} (${name})`

    const retries = said('approved').filter(({ unknown }) => unknown).length
    // A call that only ever ran as `read` has no effect to tell.
    const harmless = harmlessTools.has(name) && !lab.begun.has(callId)
    const runs = mine.filter(({ begun }) => begun || !harmless).length
    if (!['pay', 'again'].includes(name) && !harmless && runs > 1 + retries) {
      tell(`${what} had ${runs} effects with ${retries} approved retries`)
    }
    // What a tool itself says of its first attempt is its word.
    const own = giving.has(name) && mine.length > 0
    if (
      result === 'denied' &&
      !harmless &&
      !own &&
      lab.passed.includes(`before effect ${callId}`)
    ) {
      tell(`the model read denied about ${what}, which had started`)
    }
    // A form the tool returned is declined with no effect to hide; anything else must not say so.
    if (
      result === 'denied' &&
      !own &&
      lab.stoppedWrites.has(callId) &&
      said('denied').length === 0
    ) {
      tell(`the model read denied about ${what}, which had returned a form`)
    }
    const started = lab.stoppedWrites.has(callId) || lab.passed.includes(`before effect ${callId}`)
    const changed = stricter.has(name) || lab.gone.has(name)
    if (EARLY.includes(result) && (started || !changed) && !harmless && !own) {
      tell(`the model read ${String(result)} about ${what}, which had started or is valid`)
    }
    if ([...EARLY, 'denied'].includes(result) && lab.doubtful.has(callId)) {
      tell(`the model read ${String(result)} about ${what}, which an earlier process may have run`)
    }
    // A human who declines the form of a running tool stops a call that had no effect yet.
    const declined = lab.forms.includes(callId) && said('denied').length > 0
    const hides = EARLY.includes(result) || (result === 'denied' && !declined)
    if (lab.begun.has(callId) && hides && !own) {
      tell(`the model read ${String(result)} about ${what}, whose begin is saved`)
    }
    if (result === UNKNOWN && !lab.stoppedWrites.has(callId) && !lab.doubtful.has(callId)) {
      tell(`the model read that ${what} may have run, and nothing had begun`)
    }
    const outcome = journal.find(({ key }) => key.endsWith(`:1:${index}`))?.outcome
    if (outcome !== undefined && result !== undefined && result !== wordOf(outcome)) {
      tell(`the model read ${result} about ${what}, whose outcome is saved`)
    }
    const allowed = new Map<string, number>()
    for (const { right, request } of checks) {
      const { requestId } = request.approval
      if (right === 'allow') allowed.set(requestId, (allowed.get(requestId) ?? 0) + 1)
    }
    for (const { approval } of mine) {
      if (approval === undefined) {
        if (!['free', 'again'].includes(name)) tell(`${what} started with no approval`)
        continue
      }
      const left = (allowed.get(approval.requestId) ?? 0) - 1
      if (left < 0) tell(`${what} started with no check`)
      allowed.set(approval.requestId, left)
    }
    const no = refused.has(callId) || said('denied').length > 0
    // Refused by the rights service, or stopped by what a later deployment changed.
    const withdrawn = checks.some(({ right }) => right === 'refuse') || changed || own
    if (REFUSALS.includes(result) && !no && !withdrawn) {
      tell(`the model read ${result} about ${what}, which nobody refused`)
    }
  }
  if (late.length > 0) tell(`started under a past authorization: ${late.join(' ')}`)
  return problems
}
