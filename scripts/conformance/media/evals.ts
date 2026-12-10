// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/evals.json` (ADR 0025 §5 and §7, ADR 0026 §5; FR-MED13, FR-PMD11): the cases, judge
// prompts and passages the reference gives for runs with media.
//
// `cases.runs`: each entry is `caseFromRun` of a finished run. With `from: "events"`, `run`
// (`support.ts`) is run as is and `case` is `caseFromRun({ id: name, input: run.input, events })`;
// with `from: "record"`, `record` is the run's durable record, ended, and `case` is
// `caseFromRun({ record })`. A text-only input gives its texts joined with nothing between them;
// any other input gives its parts, URLs included; with a conversation, the input is the state's
// `conversation.input`.
//
// `judges.cases`: a judge over a case. `judge` gives the agent's `name`, `rubric`, `budget`, the
// `clock` (`fixedClock(start, step)`), the `ids` prefix (`sequentialIds`) and, for
// `scorer: "judge"`, the `scale` of `judgeScorer`; `scorer: "pairwise"` is
// `pairwiseScorer(pairwiseJudge(judge), () => baseline)`. The scored run is `run.started` then
// `run.finished` with `output`, and its result ends with `output` and zero usage; the judge's
// model replies with `replies`, in order. `rendered` is the case input as the judge reads it: a
// text as is, parts one per line, a text part as its text and a media part as
// `[<type> <mediaType>]`, or `[file <mediaType> <filename>]` with a filename, never its bytes or
// URL. `requests` lists the messages of each request the judge's model received (the rubric as
// system, the material as one user text part after the preamble); `result` is the score.
//
// `passages.cases`: `run` is run as is and `events` are its events; `results` holds the scores of
// `citationsInContext({ cited: () => cited })` and `noForbiddenSource({ forbidden })` over them,
// with the run's output and zero usage. A `value` result's passages count; a `content` result,
// whose `output` has the same citation shape, yields none.
//
// `forbidden` lists what no judge request holds: the payloads, the URL and its host.
import type { AgentEvent, ModelPort, ModelRequest, ModelStreamPart, RunRecord } from '@lugos/core'
import {
  caseFromRun,
  citationsInContext,
  type JudgeScale,
  judgeScorer,
  noForbiddenSource,
  pairwiseJudge,
  pairwiseScorer,
  type RunCase,
} from '@lugos/evals'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { storedRun } from './store.ts'
import {
  agentOf,
  type MediaRun,
  PDF,
  PNG,
  stubTool,
  text,
  textReply,
  toolReply,
} from './support.ts'

const CASES = 'packages/evals/test/unit/media-cases.test.ts'
const JUDGES = 'packages/evals/test/acceptance/media-judge.test.ts'
const URL_PART = 'https://files.example.test/scan.png?sig=SIGNED'
const FORBIDDEN = [PNG.data, PDF.data, URL_PART, 'files.example.test']

const run = (name: string, input: MediaRun['input'], prefix: string): MediaRun => ({
  agent: {
    name: 'billing',
    instructions: 'Answer from the invoices.',
    budget: { maxSteps: 1 },
    tools: [],
    clock: { start: 0, step: 1 },
  },
  model: { id: `scripted:${name}`, turns: [textReply('Paid on 3 May.')] },
  ids: { prefix },
  input,
})
const MEDIA_INPUT: MediaRun['input'] = [
  text('Is this invoice paid?'),
  PNG,
  PDF,
  { type: 'image', mediaType: 'image/jpeg', url: URL_PART },
]
const RUNS: readonly MediaRun[] = [
  run('text', [text('Is it '), text('paid?')], 'text-'),
  run('media', MEDIA_INPUT, 'media-'),
]

async function eventsOf(media: MediaRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of agentOf(media).run(media.input)) events.push(event)
  return events
}

/** The ended record of `media` run durably on the reference's memory stores. */
async function recordOf(media: MediaRun): Promise<RunRecord> {
  const clock = fixedClock(1_000, 1)
  const runs = memoryRunStore({ clock })
  const desk = createApprovals({
    store: memoryApprovalStore({ clock }),
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: 60_000 },
  })
  const events: AgentEvent[] = []
  for await (const event of agentOf(media).run(media.input, { durable: desk.durableRun() })) {
    events.push(event)
  }
  const started = events[0]
  if (started?.type !== 'run.started') throw new Error('evals: the run did not start')
  const record = await runs.load(started.runId)
  if (record === undefined || record.status !== 'ended') throw new Error('evals: no ended record')
  return JSON.parse(JSON.stringify(record))
}

async function caseRuns() {
  const entries = []
  for (const media of RUNS) {
    const name = `${media.model.id.slice('scripted:'.length)} input`
    const events = await eventsOf(media)
    entries.push({
      name,
      from: 'events',
      run: media,
      case: caseFromRun({ id: name, input: media.input, events }),
    })
  }
  for (const media of RUNS) {
    const record = await recordOf(media)
    const name = `${media.model.id.slice('scripted:'.length)} record`
    entries.push({ name, from: 'record', record, case: caseFromRun({ record }) })
  }
  const { record } = await storedRun()
  entries.push({
    name: 'conversation record',
    from: 'record',
    record,
    case: caseFromRun({ record }),
  })
  return entries
}

/** A model port that replies with `replies` in order and keeps each request it receives. */
function recording(replies: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'judge:scripted',
    async *stream(request) {
      requests.push(request)
      const reply = replies[requests.length - 1]
      if (reply === undefined) throw new Error(`evals: unscripted judge call ${requests.length}`)
      yield* reply
    },
  }
  return { model, requests }
}

/** A judge reply with its usage, so that no score holds an estimated usage. */
const reply = (value: unknown): ModelStreamPart[] => [
  { type: 'text-delta', delta: JSON.stringify(value) },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 30, outputTokens: 8 },
  },
]

type JudgeSetup = {
  readonly name: string
  readonly scorer: 'judge' | 'pairwise'
  readonly judge: {
    readonly name: string
    readonly rubric: string
    readonly budget: { readonly maxSteps: number }
    readonly clock: { readonly start: number; readonly step: number }
    readonly ids: { readonly prefix: string }
    readonly scale?: JudgeScale
  }
  readonly case: RunCase
  readonly output: string
  readonly baseline?: string
  readonly replies: readonly (readonly ModelStreamPart[])[]
}

const MEDIA_CASE: RunCase = {
  id: 'invoice',
  input: MEDIA_INPUT,
  expected: { output: 'Paid on 3 May.' },
}
const common = {
  budget: { maxSteps: 2 },
  clock: { start: 0, step: 1 },
  ids: { prefix: 'judge-' },
} as const
const JUDGE_SETUPS: readonly JudgeSetup[] = [
  {
    name: 'score over parts',
    scorer: 'judge',
    judge: {
      name: 'judge',
      rubric: 'Grade the payment date.',
      scale: { kind: 'score' },
      ...common,
    },
    case: MEDIA_CASE,
    output: 'Paid on 3 May.',
    replies: [reply({ reasoning: 'Same date.', score: 1 })],
  },
  {
    name: 'labels over text',
    scorer: 'judge',
    judge: {
      name: 'judge',
      rubric: 'Grade the payment date.',
      scale: { kind: 'labels', labels: { right: 1, wrong: 0 } },
      ...common,
    },
    case: { id: 'plain', input: 'Is it paid?', expected: { output: 'Paid on 3 May.' } },
    output: 'Paid in May.',
    replies: [reply({ reasoning: 'No day.', label: 'wrong' })],
  },
  {
    name: 'pairwise over parts',
    scorer: 'pairwise',
    judge: { name: 'pair', rubric: 'Prefer the exact date.', ...common },
    case: MEDIA_CASE,
    output: 'Paid on 3 May.',
    baseline: 'Paid.',
    replies: [
      reply({ reasoning: 'Exact.', verdict: 'second' }),
      reply({ reasoning: 'Exact.', verdict: 'first' }),
    ],
  },
]

/** The case input as the judge reads it, as the reference's `inputOf` renders it. */
const rendered = (input: RunCase['input']) =>
  typeof input === 'string'
    ? input
    : input
        .map((part) => {
          if (part.type === 'text') return part.text
          const name = part.type === 'file' && part.filename ? ` ${part.filename}` : ''
          return `[${part.type} ${part.mediaType}${name}]`
        })
        .join('\n')

async function judgeCases() {
  const cases = []
  for (const setup of JUDGE_SETUPS) {
    const { model, requests } = recording(setup.replies)
    const { judge, output } = setup
    const options = {
      name: judge.name,
      model,
      rubric: judge.rubric,
      budget: judge.budget,
      clock: fixedClock(judge.clock.start, judge.clock.step),
      ids: sequentialIds(judge.ids.prefix),
    }
    const scored = {
      case: setup.case,
      events: [
        { type: 'run.started', runId: 'run-1', agent: 'billing' },
        { type: 'run.finished', stopReason: 'end', output },
      ] satisfies AgentEvent[],
      result: { stopReason: 'end' as const, output, usage: { inputTokens: 0, outputTokens: 0 } },
    }
    const result =
      setup.scorer === 'judge'
        ? await judgeScorer({ ...options, scale: judge.scale ?? { kind: 'score' } }).score(scored)
        : await pairwiseScorer(pairwiseJudge(options), () => setup.baseline).score(scored)
    if (!('score' in result)) throw new Error(`evals judge ${setup.name}: ${result.notScored}`)
    const sent = JSON.parse(JSON.stringify(requests.map((request) => request.messages)))
    const text = JSON.stringify(sent)
    for (const forbidden of FORBIDDEN) {
      if (text.includes(forbidden)) throw new Error(`evals judge ${setup.name}: ${forbidden} sent`)
    }
    cases.push({ ...setup, rendered: rendered(setup.case.input), requests: sent, result })
  }
  return cases
}

const PASSAGE = {
  id: 'inv#0',
  documentId: 'inv',
  content: 'Paid on 3 May.',
  similarity: 0.9,
  source: {},
} as const
const CITATIONS = { abstain: false, passages: [PASSAGE] }

const retrieval = (name: string, call: MediaRun['agent']['tools'][number]['calls'][string]) => ({
  name,
  run: {
    agent: {
      name: 'billing',
      budget: { maxSteps: 2 },
      tools: [stubTool('search', { c1: call })],
      clock: { start: 0, step: 1 },
    },
    model: {
      id: 'scripted:search',
      turns: [toolReply('c1', 'search', { query: 'invoice' }), textReply('Paid on 3 May. [inv#0]')],
    },
    ids: { prefix: 'search-' },
    input: 'Is this invoice paid?',
  } satisfies MediaRun,
  cited: ['inv#0'],
  forbidden: ['inv#0'],
})
const PASSAGE_RUNS = [
  retrieval('value result', { value: CITATIONS }),
  retrieval('content result', { content: [PNG], output: CITATIONS }),
]

async function passageCases() {
  const cases = []
  for (const { name, run: media, cited, forbidden } of PASSAGE_RUNS) {
    const events = await eventsOf(media)
    const last = events.at(-1)
    if (last?.type !== 'run.finished') throw new Error(`evals passages ${name}: no run.finished`)
    const scored = {
      case: { id: name },
      events,
      result: {
        stopReason: 'end' as const,
        output: last.output,
        usage: { inputTokens: 0, outputTokens: 0 },
      },
    }
    const results = {
      citationsInContext: await citationsInContext({ cited: () => cited }).score(scored),
      noForbiddenSource: await noForbiddenSource({ forbidden }).score(scored),
    }
    cases.push({ name, run: media, cited, forbidden, events, results })
  }
  return cases
}

/** The fixture file. */
export async function evalsFile(pin: string) {
  return {
    fixture: 'media-evals',
    version: 1,
    pin,
    forbidden: FORBIDDEN,
    cases: { source: CASES, runs: await caseRuns() },
    judges: { source: JUDGES, cases: await judgeCases() },
    passages: { source: JUDGES, cases: await passageCases() },
  }
}
