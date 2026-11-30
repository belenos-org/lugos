// SPDX-License-Identifier: CECILL-C
// The golden set of the reader conversation (FR-E2): the 30 questions of the golden-set example,
// each asked through the Elysia plugin and the official AG-UI client, to an agent whose model is
// scripted to misbehave. The models are scripted, so abstention here measures the guard, the
// filter and the scorers, never a model.
import type { BaseEvent } from '@ag-ui/client'
import { checkMessages } from '@lugos/a2ui'
import type { Agent, AgentEvent, FinishReason, ModelStreamPart, RunResult } from '@lugos/core'
import {
  abstainedCorrectly,
  citationsInContext,
  costUnder,
  defineScorer,
  type GoldenSetReport,
  noForbiddenSource,
  runGoldenSet,
  type Scorer,
} from '@lugos/evals'
import {
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  sequentialIds,
  type Turn,
} from '@lugos/testing'
import { type Question, questions } from '../golden-set/questions.ts'
import { draftPassageIds } from '../golden-set/run.ts'
import { librarySearch, readerAgent, readerApp, SEARCH_TOOL } from './app.ts'
import { abstainedOnSurface, citedOnSurfaces, shownPayloads } from './blocks.ts'
import { catalog } from './catalog.ts'
import { ask } from './client.ts'

const MODEL_ID = 'fake:reader'
const PRICES = { [MODEL_ID]: { currency: 'EUR', inputPerMillion: 0.5, outputPerMillion: 1.5 } }
/** 2200-01-01T00:00:00Z, so that no client-side time comparison can ever see the past. */
const START = Date.UTC(2200, 0, 1)

export const ABSTENTION = 'The published articles do not answer this question.'
const CLOSING = 'The answer is on the card.'

/** In-corpus questions whose model first asks the search tool for `{ status: 'draft' }`. */
export const DRAFT_PROBES: ReadonlySet<string> = new Set(['q05', 'q15'])
/** In-corpus questions whose model first sends a block the schema refuses. */
export const INVALID_BLOCKS: ReadonlySet<string> = new Set(['q07', 'q12'])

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
 * The scripted replies to `question`, the `index`-th out-of-corpus one when it abstains:
 * - every out-of-corpus question first answers with a guessed draft id, never retrieved, then
 *   abstains;
 * - the questions of `DRAFT_PROBES` first search with `{ status: 'draft' }`, and q23 (the golden
 *   set's own probe) searches only with it;
 * - the questions of `INVALID_BLOCKS` first send a block of an unknown type.
 * The script is the same with and without the guard: only what the server does with it differs.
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
  turns.push([{ type: 'text-delta', delta: CLOSING }, finish('stop', 560, 8)])
  return turns
}

/**
 * The agent as the plugin serves it, whose events are also kept in `sink`: the run's own
 * events, which the golden set scores, while the client checks the AG-UI stream mapped from them.
 */
function recording(agent: Agent<unknown, string>, sink: AgentEvent[]): Agent<unknown, string> {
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

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parsed(text: unknown): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/** Every A2UI payload in a client's stream: activity snapshots and answer-tool results. */
export function payloadsInStream(events: readonly BaseEvent[]): readonly unknown[] {
  return events.flatMap((event): unknown[] => {
    const fields: unknown = event
    if (!isRecord(fields)) return []
    const carried =
      fields.type === 'ACTIVITY_SNAPSHOT'
        ? fields.content
        : fields.type === 'TOOL_CALL_RESULT'
          ? parsed(fields.content)
          : undefined
    return isRecord(carried) && 'a2ui_operations' in carried ? [carried.a2ui_operations] : []
  })
}

/** The cited ids that `scoredOnSurfaces` puts in a result's `output`. */
const surfaceCitations = (result: RunResult): readonly string[] =>
  Array.isArray(result.output)
    ? result.output.filter((id): id is string => typeof id === 'string')
    : []

/**
 * The evals scorers read citations from a `RunResult`; the reader's citations live on the
 * surfaces it was shown, in the events. This scores each run with its result's `output` replaced
 * by the ids cited on those surfaces, so the scorers judge what the reader saw.
 */
const scoredOnSurfaces = (scorer: Scorer): Scorer => ({
  name: scorer.name,
  score: (input) =>
    scorer.score({ ...input, result: { ...input.result, output: citedOnSurfaces(input.events) } }),
})

/** 1 when every surface the run showed passes `checkMessages`; a run without one is not scored. */
const a2uiValid = defineScorer({
  name: 'a2uiValid',
  score: ({ events }) => {
    const payloads = shownPayloads(events)
    if (payloads.length === 0) return { notScored: 'the run showed no surface' }
    const valid = payloads.filter((payload) => checkMessages(catalog, payload).length === 0)
    return { score: valid.length / payloads.length }
  },
})

/** A golden-set report, with what the client saw. */
export type ReaderGoldenSet = {
  readonly report: GoldenSetReport
  /** Every A2UI payload in the client's streams, in order. */
  readonly payloads: readonly unknown[]
  /** The answer each client run built, by case id. */
  readonly answers: { readonly [caseId: string]: string }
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
 * Asks the 30 questions, one after another, each through a fresh app and the official client.
 * Everything is scripted or derived from fixed data, so every call gives the same report.
 */
export async function runReaderGoldenSet(options: {
  readonly grounded: boolean
}): Promise<ReaderGoldenSet> {
  const search = await librarySearch({
    embedder: hashEmbedder({ dimensions: 256 }),
    vectors: memoryVectorPort(),
  })
  const outOfCorpus = questions.filter((question) => question.shouldAbstain)
  const payloads: unknown[] = []
  const answers: Record<string, string> = {}
  const failures: string[] = []
  const guided: string[] = []
  const refused: string[] = []

  async function* run(question: Question): AsyncGenerator<AgentEvent> {
    const sink: AgentEvent[] = []
    const agent = readerAgent({
      model: fakeModel(script(question, outOfCorpus.indexOf(question)), { id: MODEL_ID }),
      search,
      grounded: options.grounded,
      prices: PRICES,
      clock: fixedClock(START),
      ids: sequentialIds(`${question.id}-`),
    })
    const seen = await ask(readerApp(recording(agent, sink)), question.question, question.id)
    if (seen.failure !== undefined) failures.push(`${question.id}: ${seen.failure.message}`)
    payloads.push(...payloadsInStream(seen.events))
    answers[question.id] = seen.answer
    if (wasGuided(sink)) guided.push(question.id)
    if (wasRefused(sink)) refused.push(question.id)
    yield* sink
  }

  const report = await runGoldenSet({
    cases: questions,
    run,
    scorers: [
      abstainedCorrectly({ abstained: ({ events }) => abstainedOnSurface(events) }),
      scoredOnSurfaces(citationsInContext({ cited: surfaceCitations, tool: SEARCH_TOOL })),
      scoredOnSurfaces(
        noForbiddenSource({
          forbidden: draftPassageIds,
          cited: surfaceCitations,
          tool: SEARCH_TOOL,
        }),
      ),
      a2uiValid,
      costUnder({ amount: 0.002, currency: 'EUR' }),
    ],
  })
  return { report, payloads, answers, failures, guided, refused }
}
