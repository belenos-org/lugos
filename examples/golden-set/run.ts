// SPDX-License-Identifier: CECILL-C
// Runs the golden set of the Orvane Library Cooperative offline: the corpus is indexed with the
// deterministic embedder into the in-memory vector port, and each question is put to an agent
// whose only tool searches published articles, with a model scripted for that question.
import { type AgentEvent, defineAgent, type RunResult } from '@lugos/core'
import {
  abstainedCorrectly,
  citationsInContext,
  costUnder,
  defineScorer,
  type GoldenSetReport,
  noForbiddenSource,
  runGoldenSet,
} from '@lugos/evals'
import { chunkMarkdown, indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import {
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  sequentialIds,
} from '@lugos/testing'
import { articles } from './corpus.ts'
import { type Question, questions } from './questions.ts'

/** How articles are cut into chunks; each article of this corpus fits in one chunk per section. */
export const CHUNKING = { size: 600, overlap: 80 }

/**
 * The similarity below which retrieval abstains, calibrated for `hashEmbedder` on this corpus:
 * every passage that answers a question scores above it. The embedder counts shared words, not
 * meaning, so some out-of-corpus questions still retrieve unrelated passages above it.
 */
export const MIN_SIMILARITY = 0.25

/** The scripted model's reply when the passages do not answer the question. */
export const ABSTENTION = 'The published articles do not answer this question.'

const MODEL_ID = 'fake:librarian'

/** The ids of every chunk of a draft: no retrieval and no answer may ever contain one. */
export const draftPassageIds: readonly string[] = articles
  .filter((article) => article.metadata.status === 'draft')
  .flatMap((article) =>
    chunkMarkdown(article.text, CHUNKING).map((_, index) => `${article.documentId}#${index}`),
  )

/** This application's citation format: `[passage id]` in the answer's text. */
export const cited = (result: RunResult): readonly string[] =>
  typeof result.output === 'string'
    ? [...result.output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')
    : []

/** The two turns of the scripted model: search with the question, then answer or abstain. */
function script(question: Question) {
  const input =
    question.filter === undefined
      ? { query: question.question }
      : { query: question.question, filter: question.filter }
  const reply =
    question.answer === undefined
      ? ABSTENTION
      : [question.answer, ...(question.cites ?? []).map((id) => `[${id}]`)].join(' ')
  return fakeModel(
    [
      [
        {
          type: 'tool-call',
          callId: `${question.id}-search`,
          name: 'search',
          input: JSON.stringify(input),
        },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 120, outputTokens: 16 },
        },
      ],
      [
        { type: 'text-delta', delta: reply },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 480, outputTokens: 40 },
        },
      ],
    ],
    { id: MODEL_ID },
  )
}

/** Whether the run searched and every search result abstained (a failed search does not). */
function retrievalAbstained(events: readonly AgentEvent[]): boolean {
  const results = events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))
  return (
    results.length > 0 &&
    results.every(
      (result) =>
        result.kind === 'value' &&
        typeof result.output === 'object' &&
        result.output !== null &&
        'abstain' in result.output &&
        result.output.abstain === true,
    )
  )
}

/**
 * Indexes the corpus into a fresh vector port, runs the 30 questions and returns the report.
 * Everything is scripted or derived from fixed data, so every call returns the same report.
 */
export async function runLibraryGoldenSet(): Promise<GoldenSetReport> {
  const embedder = hashEmbedder({ dimensions: 256 })
  const vectors = memoryVectorPort()
  await indexDocuments({ embedder, vectors, chunking: CHUNKING, documents: articles })
  const search = retrievalTool(
    retriever({
      embedder,
      vectors,
      mandatoryFilter: [{ status: 'published' }],
      topK: 3,
      minSimilarity: MIN_SIMILARITY,
      sourceKeys: ['title'],
    }),
  )
  return runGoldenSet({
    cases: questions,
    run: (question) =>
      defineAgent({
        name: 'librarian',
        instructions:
          'Answer only from the passages the search tool returns, and cite each passage you use as [id]. When they do not answer the question, say so.',
        model: script(question),
        tools: [search],
        budget: { maxSteps: 4 },
        prices: { [MODEL_ID]: { currency: 'EUR', inputPerMillion: 0.5, outputPerMillion: 1.5 } },
        clock: fixedClock(Date.UTC(2026, 10, 30)),
        ids: sequentialIds(`${question.id}-`),
      }).run(question.question),
    scorers: [
      abstainedCorrectly({ abstained: ({ result }) => result.output === ABSTENTION }),
      citationsInContext({ cited, tool: 'search' }),
      noForbiddenSource({ forbidden: draftPassageIds, cited, tool: 'search' }),
      costUnder({ amount: 0.001, currency: 'EUR' }),
      // How often the retrieval itself abstained on the out-of-corpus questions: a measure of
      // MIN_SIMILARITY with this embedder. Answerable questions are not scored by it.
      defineScorer({
        name: 'retrievalAbstained',
        score: ({ case: question, events }) =>
          question.shouldAbstain === true
            ? { score: retrievalAbstained(events) ? 1 : 0 }
            : { notScored: 'the question is answerable' },
      }),
    ],
  })
}
