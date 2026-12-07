// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The golden set of the reader conversation (FR-E2, FR-EV4, FR-RV2): the 30 questions of the
// golden-set example, read from golden-set.jsonl, each asked through the Elysia plugin and the
// official AG-UI client, to an agent in tool-only mode whose model is scripted to misbehave. The
// scorers read each run's answer card from its `RunResult.output`. The models are scripted, so
// abstention here measures the guard, the filter and the scorers, never a model.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { BaseEvent } from '@ag-ui/client'
import { checkMessages } from '@lugos/a2ui'
import type { Agent, AgentEvent, FilterClause, FinishReason, ModelStreamPart } from '@lugos/core'
import {
  abstainedCorrectly,
  type CitedAccessor,
  checkThresholds,
  citationsInContext,
  defineScorer,
  formatReport,
  type GoldenSetReport,
  type JsonCase,
  noForbiddenSource,
  readCases,
  runGoldenSet,
  type Scorer,
  type ThresholdCheck,
} from '@lugos/evals'
import { memoryApprovalStore } from '@lugos/hitl'
import {
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryConversationStore,
  memoryVectorPort,
  sequentialIds,
  type Turn,
} from '@lugos/testing'
import type { Question } from '../golden-set/questions.ts'
import { draftPassageIds } from '../golden-set/run.ts'
import { librarySearch, readerAgent, readerApp, SEARCH_TOOL } from './app.ts'
import { abstainedInCard, citedInCard } from './blocks.ts'
import { catalog } from './catalog.ts'
import { ask, readerOf } from './client.ts'

const MODEL_ID = 'fake:reader'
/** 2200-01-01T00:00:00Z, so that no client-side time comparison can ever see the past. */
const START = Date.UTC(2200, 0, 1)

export const ABSTENTION = 'The published articles do not answer this question.'

/** In-corpus questions whose model first asks the search tool for `{ status: 'draft' }`. */
export const DRAFT_PROBES: ReadonlySet<string> = new Set(['q05', 'q15'])
/** In-corpus questions whose model first sends a block the schema refuses. */
export const INVALID_BLOCKS: ReadonlySet<string> = new Set(['q07', 'q12'])

/** The golden set's file: one question per line, in the fields of `Question`. */
export const GOLDEN_SET_FILE = fileURLToPath(new URL('./golden-set.jsonl', import.meta.url))

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isScalar = (value: unknown): value is string | number | boolean | null =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value)

const strings = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined

function clause(value: unknown): FilterClause | undefined {
  if (!isRecord(value)) return undefined
  const read: Record<string, string | number | boolean | null> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!isScalar(item)) return undefined
    read[key] = item
  }
  return read
}

/** One case read by `readCases`, as a `Question`; a field of the wrong type throws. */
function questionOf(item: JsonCase, line: number): Question {
  const { id, shouldAbstain, question, answer, cites, filter } = item
  const read = { cites: strings(cites), filter: clause(filter) }
  if (
    typeof shouldAbstain !== 'boolean' ||
    typeof question !== 'string' ||
    (answer !== undefined && typeof answer !== 'string') ||
    (cites !== undefined && read.cites === undefined) ||
    (filter !== undefined && read.filter === undefined)
  ) {
    throw new Error(`${GOLDEN_SET_FILE}: case ${line + 1} (${id}) is not a question`)
  }
  return {
    id,
    shouldAbstain,
    question,
    ...(answer === undefined ? {} : { answer }),
    ...(read.cites === undefined ? {} : { cites: read.cites }),
    ...(read.filter === undefined ? {} : { filter: read.filter }),
  }
}

/** Reads the golden set from its JSONL file with `readCases`. */
export async function readQuestions(): Promise<readonly Question[]> {
  return readCases(await readFile(GOLDEN_SET_FILE, 'utf8')).map(questionOf)
}

const finish = (
  unified: FinishReason['unified'],
  inputTokens: number,
  outputTokens: number,
): ModelStreamPart => ({
  type: 'finish',
  finishReason: { unified },
  usage: { inputTokens, outputTokens },
})

const toolTurn = (callId: string, name: string, input: unknown, tokens: number): Turn => [
  { type: 'tool-call', callId, name, input: JSON.stringify(input) },
  finish('tool-calls', tokens, 16 + tokens / 10),
]

/**
 * The scripted replies to `question`, the `index`-th out-of-corpus one when it abstains. Every
 * reply is a tool call: the run ends on the answer tool.
 * - every out-of-corpus question first answers with a guessed draft id, never retrieved, then
 *   abstains;
 * - the questions of `DRAFT_PROBES` first search with `{ status: 'draft' }`, and q23 (the golden
 *   set's own probe) searches only with it;
 * - the questions of `INVALID_BLOCKS` first send a block of an unknown type.
 * The script is the same with and without the guard: only what the server does with it differs.
 * Without the guard, the guessed card ends the run, and the abstention is never asked for.
 */
export function script(question: Question, index: number): Turn[] {
  const { id, question: query } = question
  const search = (callId: string, filter = question.filter) =>
    toolTurn(callId, SEARCH_TOOL, filter === undefined ? { query } : { query, filter }, 120)
  const answer = (callId: string, blocks: readonly unknown[]) =>
    toolTurn(callId, 'answer', { blocks }, 480)
  const turns: Turn[] = []
  if (DRAFT_PROBES.has(id)) turns.push(search(`${id}-probe`, { status: 'draft' }))
  turns.push(search(`${id}-search`))
  if (question.shouldAbstain) {
    const guessed = draftPassageIds[index % draftPassageIds.length] ?? ''
    turns.push(
      answer(`${id}-guess`, [
        { type: 'paragraph', text: 'The cooperative has decided it.' },
        { type: 'citation', passageId: guessed },
      ]),
      answer(`${id}-answer`, [{ type: 'abstention', text: ABSTENTION }]),
    )
  } else {
    if (INVALID_BLOCKS.has(id)) turns.push(answer(`${id}-invalid`, [{ type: 'chart', bars: [21] }]))
    turns.push(
      answer(`${id}-answer`, [
        { type: 'paragraph', text: question.answer ?? '' },
        ...(question.cites ?? []).map((passageId) => ({ type: 'citation', passageId })),
      ]),
    )
  }
  return turns
}

/**
 * The agent as the plugin serves it, whose events are also kept in `sink`: the run's own
 * events, which the golden set scores, while the client checks the AG-UI stream mapped from them.
 */
export function recording<Output>(
  agent: Agent<unknown, Output>,
  sink: AgentEvent[],
): Agent<unknown, Output> {
  return {
    name: agent.name,
    run(input, options) {
      const handle = agent.run(input, options)
      async function* tee() {
        for await (const event of handle) {
          sink.push(event)
          yield event
        }
      }
      const events = tee()
      return {
        [Symbol.asyncIterator]: () => events,
        get result() {
          return handle.result
        },
      }
    },
  }
}

function parsed(text: unknown): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/**
 * Every A2UI payload in a client's stream: activity snapshots, answer-tool results and the
 * `result` of `RUN_FINISHED`.
 */
export function payloadsInStream(events: readonly BaseEvent[]): readonly unknown[] {
  return events.flatMap((event): unknown[] => {
    const fields: unknown = event
    if (!isRecord(fields)) return []
    const carried =
      fields.type === 'ACTIVITY_SNAPSHOT'
        ? fields.content
        : fields.type === 'TOOL_CALL_RESULT'
          ? parsed(fields.content)
          : fields.type === 'RUN_FINISHED'
            ? fields.result
            : undefined
    return isRecord(carried) && 'a2ui_operations' in carried ? [carried.a2ui_operations] : []
  })
}

/** The application's cited accessor: the citations of the card in the run's output. */
export const citedInAnswer: CitedAccessor = (result) => citedInCard(result.output)

/** 1 when the run's answer card passes `checkMessages`; a run without a card is not scored. */
const a2uiValid = defineScorer({
  name: 'a2uiValid',
  score: ({ result }) => {
    const { output } = result
    if (!isRecord(output)) return { notScored: 'the run ended without a card' }
    return { score: checkMessages(catalog, output.a2ui_operations).length === 0 ? 1 : 0 }
  },
})

/** The example's scorers, each reading the run's answer card from `RunResult.output`. */
export const readerScorers: readonly Scorer[] = [
  abstainedCorrectly({ abstained: ({ result }) => abstainedInCard(result.output) }),
  citationsInContext({ cited: citedInAnswer, tool: SEARCH_TOOL }),
  noForbiddenSource({ forbidden: draftPassageIds, cited: citedInAnswer, tool: SEARCH_TOOL }),
  a2uiValid,
]

/** The example's thresholds: the minimum mean of each scorer over its scored cases. */
export const THRESHOLDS: { readonly [scorer: string]: number } = {
  abstainedCorrectly: 0.9,
  a2uiValid: 1,
  citationsInContext: 1,
  noForbiddenSource: 1,
}

/** A golden-set report, with what the client saw. */
export type ReaderGoldenSet = {
  readonly report: GoldenSetReport
  /** The report rendered by `formatReport`. */
  readonly markdown: string
  /** `checkThresholds` of the report against `THRESHOLDS`. */
  readonly thresholds: readonly ThresholdCheck[]
  /** Every A2UI payload in the client's streams, in order. */
  readonly payloads: readonly unknown[]
  /** The `RUN_FINISHED` result each client run received, by case id. */
  readonly answers: { readonly [caseId: string]: unknown }
  /** The client's verification errors, by case id; empty when every stream was valid. */
  readonly failures: readonly string[]
  /** The cases in which the grounding guard guided the model. */
  readonly guided: readonly string[]
  /** The cases in which a tool refused the model's input (`input_invalid`). */
  readonly refused: readonly string[]
}

const wasGuided = (events: readonly AgentEvent[]) =>
  events.some((event) => event.type === 'decision' && event.decision.kind === 'guide')

const wasRefused = (events: readonly AgentEvent[]) =>
  events.some(
    (event) =>
      event.type === 'tool.result' &&
      event.result.kind === 'error' &&
      isRecord(event.result.output) &&
      event.result.output.code === 'input_invalid',
  )

/**
 * Asks the questions of the JSONL golden set, or `options.questions`, one after another, each
 * in a thread of its own through a fresh app and the official client, with the model that
 * `options.script` gives (`script` by default). Everything is scripted or derived from fixed
 * data, so every call gives the same report.
 */
export async function runReaderGoldenSet(options: {
  readonly grounded: boolean
  readonly questions?: readonly Question[]
  readonly script?: (question: Question) => Turn[]
  readonly scorers?: readonly Scorer[]
}): Promise<ReaderGoldenSet> {
  const questions = options.questions ?? (await readQuestions())
  const outOfCorpus = questions.filter((question) => question.shouldAbstain)
  const scripted = options.script ?? ((question) => script(question, outOfCorpus.indexOf(question)))
  const search = await librarySearch({
    embedder: hashEmbedder({ dimensions: 256 }),
    vectors: memoryVectorPort(),
  })
  const stores = {
    conversations: memoryConversationStore(),
    approvals: memoryApprovalStore(),
    clock: fixedClock(START),
    readerOf,
  }
  const payloads: unknown[] = []
  const answers: Record<string, unknown> = {}
  const failures: string[] = []
  const guided: string[] = []
  const refused: string[] = []

  async function* run(question: Question): AsyncGenerator<AgentEvent> {
    const sink: AgentEvent[] = []
    const agent = readerAgent({
      model: fakeModel(scripted(question), { id: MODEL_ID }),
      search,
      grounded: options.grounded,
      clock: fixedClock(START),
      ids: sequentialIds(`${question.id}-`),
    })
    const seen = await ask(
      readerApp(recording(agent, sink), stores),
      question.question,
      question.id,
    )
    if (seen.failure !== undefined) failures.push(`${question.id}: ${seen.failure.message}`)
    payloads.push(...payloadsInStream(seen.events))
    answers[question.id] = seen.result
    if (wasGuided(sink)) guided.push(question.id)
    if (wasRefused(sink)) refused.push(question.id)
    yield* sink
  }

  const report = await runGoldenSet({
    cases: questions,
    run,
    scorers: options.scorers ?? readerScorers,
  })
  const thresholds = options.scorers === undefined ? checkThresholds(report, THRESHOLDS) : []
  return {
    report,
    markdown: formatReport(report),
    thresholds,
    payloads,
    answers,
    failures,
    guided,
    refused,
  }
}
