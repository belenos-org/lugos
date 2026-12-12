// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The retry fixtures (ADR 0008 §4, amended on 12 December 2026; `lugos-hkn`, `lugos-8d1`): durable
// runs whose tool call runs again, under `conformance/fixtures/retries/<case>/` in the form of the
// run fixtures, with those whose `beforeTool` hook is asked again at recovery (§5; `lugos-hlq`) and
// those whose tool a later deployment removed (§5; `lugos-k8d`), and those whose rerun fails, or
// whose tool a later deployment declares otherwise (`lugos-5is`).
// They are outside the closed list of `fixtures/runs/`, whose cases run each write
// call at most once per key. `edited-after-begin` starts from a record that no writing process of
// `runs.ts` leaves: the one of a process killed after it resumed and saved its begin.
import type { Decision, RunRecord } from '@lugos/core'
import { memoryRunStore } from '@lugos/hitl'
import { canonicalize } from './canonical.ts'
import { type RunSetup, type RunTool, resumeRecord, writeRecord } from './runs.ts'
import { textTurn, toolTurn } from './scenarios/support.ts'
import { checkSchema } from './schema.ts'

const RETRIES = 'conformance/fixtures/retries'
const SOURCE = 'packages/hitl/test/acceptance/retried-calls.test.ts'
const HOOK_SOURCE = 'packages/hitl/test/acceptance/before-tool-after-crash.test.ts'
const GONE_SOURCE = 'packages/hitl/test/acceptance/missing-tool.test.ts'
const CHANGED_SOURCE = 'packages/hitl/test/acceptance/changed-tool.test.ts'

const publish = (options: Pick<RunTool, 'idempotent' | 'needsApproval'> = {}): RunTool => ({
  name: 'publish',
  description: 'The publish tool.',
  inputSchema: { type: 'object' },
  effect: 'write',
  ...options,
})
const PUBLISHED = { c1: { value: { url: '/posts/1' } } } as const
const FORM = {
  c1: {
    elicitation: {
      message: 'Publish on the front page?',
      requestedSchema: { type: 'object', properties: { front: { type: 'boolean' } } },
    },
    carry: { asked: 1 },
  },
} as const
/** An edit whose JSON text the languages must write alike: an accent and two numbers, with
 * its keys in order, since a `resume.json` is canonical. */
const EDIT = { post: 'édité', views: 1e21, weight: 0.5 }
const EDITED = { c1: { answer: 'approved', input: EDIT } } as const
const APPROVED = { c1: { answer: 'approved' } } as const
const FILLED = { c1: { answer: 'approved', content: { front: true } } } as const
const USED_KEY = { c1: { throw: 'key already used' } } as const
const REFUSED = {
  c1: { error: { code: 'input_invalid', message: 'the service knows no such draft' } },
} as const
const DENY: Decision = { kind: 'deny', reason: 'quota' }
const ASK: Decision = { kind: 'interrupt', reason: 'quota' }
const DECLINED = { c1: { answer: 'denied', action: 'decline', reason: 'declined' } } as const

/** The two processes' fixed parts, as `scenarios/runs.ts` has them. */
function setup(
  tool: RunTool,
  write: Pick<RunSetup['write'], 'calls' | 'kill'>,
  resume: Pick<RunSetup['resume'], 'calls' | 'answers' | 'beforeTool' | 'tools' | 'endOn'> &
    Partial<Pick<RunSetup['resume'], 'turns'>>,
): RunSetup {
  return {
    agent: { name: 'publisher', budget: { maxSteps: 4 } },
    model: 'test:scripted',
    lease: { ms: 60_000 },
    tools: [tool],
    write: {
      clock: { start: 0, step: 1 },
      ids: { prefix: 'w-' },
      lease: { owner: 'first-process', clock: { start: 1000, step: 1 } },
      input: 'Publish my draft.',
      turns: [toolTurn([['c1', 'publish', '{"post":"draft"}']])],
      ...write,
    },
    resume: {
      clock: { start: 0, step: 1 },
      ids: { prefix: 'r-' },
      lease: { owner: 'second-process', clock: { start: 200_000, step: 1 } },
      turns: [textTurn(['Done.'])],
      ...resume,
    },
  }
}

/** A retry case: the reference test it reproduces an entry of, and whether a resume died first. */
export type RetryCase = {
  readonly source?: string
  readonly title: string
  readonly setup: RunSetup
  readonly diedResuming?: true
}

const EDITED_FORM =
  'given a call approved with an edited input that returns a form, with and without runs, when the form is answered, then the form shows the edited input and the call runs again with it'
const EDITED_CRASH =
  'given a call approved with an edited input, when the process dies after the begin, once then twice, and each question about its unknown outcome is approved, then every question shows the edited input and the call runs with it, once'
const DECLINED_FORM =
  'given a call that may have run and runs again, after an approved question or because it is idempotent, when it returns a form and the human declines it, then the model reads tool_outcome_unknown'
const CRASHED_TWICE =
  'given an idempotent call whose form was answered, when its rerun dies, then its recovery, and the next attempt returns a form that the human declines, then the model reads tool_outcome_unknown'

const HOOK_DENIES =
  'given a call that had begun, idempotent or not, when the hook denies it or answers in its place, then the model reads tool_outcome_unknown with its words and the call does not run'
const HOOK_ASKS =
  'given a call that had begun, idempotent or not, when the hook interrupts, then its question carries outcomeUnknown and takes no edited input, a denial gives tool_outcome_unknown and an approval runs the call once with its input'
const HOOK_SETTLED =
  'given a call whose outcome was saved, when the hook denies it, answers in its place or interrupts, then the saved outcome is used, with no question and no second run'
const GONE =
  'given a call whose tool the recovering process no longer has, when the run recovers, then a saved outcome is used as it is, a begun call reads tool_outcome_unknown with no question, idempotent or not, and a call that had not begun reads unknown_tool; nothing runs again'
const GONE_APPROVED =
  'given an approved call whose tool is gone, when the run resumes, then the model reads tool_outcome_unknown when the call may have run: a begun call, an approved retry, an idempotent rerun, an answered form the tool had returned, with or without a run store, after a lapse too; a call that had not begun reads tool_failed, and a saved outcome is used'
const RERUN_THROWS =
  'given a call that may have run, when its idempotent rerun or its approved retry throws, or reports tool_failed, then the model reads tool_outcome_unknown with the words of the error, and the journal keeps it so, with the usage the tool reported, for the next recovery'
const RERUN_REFUSES =
  'given a call that may have run, when its idempotent rerun or its approved retry returns a code that says that nothing happened, then the model reads tool_outcome_unknown with the message of the tool, and the journal keeps it so; a code that leaves the outcome open stays'
const NOW_READ =
  'given a call that may have run, when its tool becomes read, then its approved retry saves its begin: after a second crash a human is asked again, and nothing runs twice under one approval'
const NOW_END =
  'given a saved outcome, when its tool becomes the end tool, then the outcome is used: the model reads a saved tool content, and a saved value ends the run; content that the end tool itself returned reads tool_failed, also after a crash, and tool_outcome_unknown on an approved retry'

/** The retry cases, by folder name. */
export const RETRY_CASES: Readonly<Record<string, RetryCase>> = {
  // The resumed process died after its begin: the question, then the result, hold the edit.
  'edited-after-begin': {
    title: EDITED_CRASH,
    setup: setup(
      publish({ needsApproval: true }),
      { calls: {} },
      { calls: PUBLISHED, answers: [EDITED, APPROVED] },
    ),
    diedResuming: true,
  },
  // No crash: the call returns a form twice, both show the edit, and declining the last one denies.
  'edited-then-form': {
    title: EDITED_FORM,
    setup: setup(
      publish({ needsApproval: true }),
      { calls: {} },
      { calls: FORM, answers: [EDITED, FILLED, DECLINED] },
    ),
  },
  // The hook, asked again, interrupts a call that had begun: a denial leaves its outcome unknown.
  'hook-asks-begun': {
    source: HOOK_SOURCE,
    title: HOOK_ASKS,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'begin' },
      {
        calls: PUBLISHED,
        beforeTool: { c1: ASK },
        answers: [{}, { c1: { answer: 'denied', reason: 'quota' } }],
      },
    ),
  },
  // The hook denies a call that had begun.
  'hook-denies-begun': {
    source: HOOK_SOURCE,
    title: HOOK_DENIES,
    setup: setup(
      publish({ idempotent: true }),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: PUBLISHED, beforeTool: { c1: DENY }, answers: [{}] },
    ),
  },
  // The hook denies a call whose outcome was saved: the outcome stands.
  'hook-denies-settled': {
    source: HOOK_SOURCE,
    title: HOOK_SETTLED,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'settle' },
      { calls: {}, beforeTool: { c1: DENY }, answers: [{}] },
    ),
  },
  // The rerun that followed an answered form died: its recovery keeps the attempt in the begin it
  // saves (`final-record.json`), so that a second death does not hide the possible effect.
  'idempotent-form-answered': {
    title: CRASHED_TWICE,
    setup: setup(
      publish({ idempotent: true }),
      { calls: FORM },
      { calls: FORM, answers: [FILLED, DECLINED] },
    ),
    diedResuming: true,
  },
  // The recovery of an idempotent call returns a form: declining it leaves the outcome unknown.
  'idempotent-form-declined': {
    title: DECLINED_FORM,
    setup: setup(
      publish({ idempotent: true }),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: FORM, answers: [{}, DECLINED] },
    ),
  },
  // An idempotent call runs again alone and its tool refuses the input, as a remote server may: the
  // first attempt may have had its effect.
  'rerun-refuses': {
    source: CHANGED_SOURCE,
    title: RERUN_REFUSES,
    setup: setup(
      publish({ idempotent: true }),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: REFUSED, answers: [{}] },
    ),
  },
  // An idempotent call runs again alone and throws: the first attempt may have had its effect.
  'rerun-throws': {
    source: CHANGED_SOURCE,
    title: RERUN_THROWS,
    setup: setup(
      publish({ idempotent: true }),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: USED_KEY, answers: [{}] },
    ),
  },
  // An approved retry returns a form: declining it leaves the outcome unknown.
  'retry-form-declined': {
    title: DECLINED_FORM,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: FORM, answers: [{}, APPROVED, DECLINED] },
    ),
  },
  // An approved retry throws: the first attempt may have had its effect.
  'retry-throws': {
    source: CHANGED_SOURCE,
    title: RERUN_THROWS,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: USED_KEY, answers: [{}, APPROVED] },
    ),
  },
  // The process died after the begin of an approved call; the next one no longer has the tool.
  'tool-gone-approved': {
    source: GONE_SOURCE,
    title: GONE_APPROVED,
    setup: setup(
      publish({ needsApproval: true }),
      { calls: {} },
      { calls: {}, tools: [], answers: [APPROVED] },
    ),
    diedResuming: true,
  },
  // The same for a call that no human approved, then for one whose outcome was saved.
  'tool-gone-begun': {
    source: GONE_SOURCE,
    title: GONE,
    setup: setup(
      publish({ idempotent: true }),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: {}, tools: [], answers: [{}] },
    ),
  },
  'tool-gone-settled': {
    source: GONE_SOURCE,
    title: GONE,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'settle' },
      { calls: {}, tools: [], answers: [{}] },
    ),
  },
  // A saved tool content, whose tool is now the end tool, is read as it is; a new call then ends.
  'tool-now-end': {
    source: CHANGED_SOURCE,
    title: NOW_END,
    setup: setup(
      publish(),
      { calls: { c1: { content: [{ type: 'text', text: 'Page 1' }], output: 1 } }, kill: 'settle' },
      {
        calls: { c2: { value: 'done' } },
        endOn: 'publish',
        turns: [toolTurn([['c2', 'publish', '{"post":"final"}']])],
        answers: [{}],
      },
    ),
  },
  // The tool is now `read`: the approved retry still saves its begin (`final-record.json`).
  'tool-now-read': {
    source: CHANGED_SOURCE,
    title: NOW_READ,
    setup: setup(
      publish(),
      { calls: PUBLISHED, kill: 'begin' },
      { calls: PUBLISHED, tools: [{ ...publish(), effect: 'read' }], answers: [{}, APPROVED] },
    ),
  },
}

/** The record a process leaves when it dies after it resumed `record` and saved its call's begin. */
async function afterBegin(record: RunRecord): Promise<RunRecord> {
  const store = memoryRunStore()
  await store.create(record)
  const lease = { owner: 'killed-process', expiresAt: 160_000 }
  const acquired = await store.acquire(record.runId, record.version, lease, 100_000)
  if (acquired.kind !== 'ok') throw new Error(`retries: ${acquired.kind} on ${record.runId}`)
  const [request] = record.state.approvals
  const entry = {
    key: `${record.runId}:1:0`,
    ...(request?.elicitation && { attempt: request.requestId }),
  }
  const held = { owner: lease.owner, version: acquired.record.version }
  await store.write(record.runId, held, { entry, expiresAt: 160_001 })
  const left = await store.load(record.runId)
  if (left === undefined) throw new Error(`retries: the store lost ${record.runId}`)
  return left
}

/** The record a retry case starts from, as the reference writes it. */
export async function retryRecord({ setup, diedResuming }: RetryCase): Promise<RunRecord> {
  const { record } = await writeRecord(setup)
  return diedResuming ? afterBegin(record) : record
}

/** Every retry fixture, by path relative to the repository root. */
export async function retryFixtures(
  pin: string,
  schema: { readonly [keyword: string]: unknown },
): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const [name, retry] of Object.entries(RETRY_CASES)) {
    const record = await retryRecord(retry)
    const resumed = await resumeRecord(retry.setup, record)
    const fixture = {
      fixture: 'run',
      version: 1,
      pin,
      source: retry.source ?? SOURCE,
      title: retry.title,
    }
    const header = { ...fixture, order: 'exact', ...retry.setup }
    const problems = checkSchema(schema, JSON.parse(canonicalize(header)))
    if (problems.length > 0) throw new Error(`retries/${name}: ${problems.join('; ')}`)
    files.set(`${RETRIES}/${name}/resume.json`, `${canonicalize(header)}\n`)
    files.set(`${RETRIES}/${name}/record.json`, `${canonicalize(record)}\n`)
    files.set(`${RETRIES}/${name}/expected.jsonl`, resumed.lines.map((l) => `${l}\n`).join(''))
    files.set(`${RETRIES}/${name}/final-record.json`, `${canonicalize(resumed.record)}\n`)
  }
  return files
}
