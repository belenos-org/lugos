// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-E2, FR-NET1, FR-ASK8, FR-EV4 and FR-RV2: the reader conversation runs offline end to end,
// in tool-only mode, through the Elysia plugin and the official AG-UI client: with adversarial
// scripted models, with the real OpenAI-compatible adapter over synthetic cassettes, and as a
// conversation whose last follow-up the model clarifies with a form.
import { fileURLToPath } from 'node:url'
import { checkMessages } from '@lugos/a2ui'
import { type AgentEvent, type RunResult, resultFromEvents } from '@lugos/core'
import type { GoldenSetReport, Scorer, ScorerInput } from '@lugos/evals'
import { memoryApprovalStore } from '@lugos/hitl'
import { openAICompatible } from '@lugos/provider-openai-compatible'
import {
  type Fetch,
  fakeModel,
  fixedClock,
  hashEmbedder,
  memoryConversationStore,
  memoryVectorPort,
  recordReplay,
  sequentialIds,
} from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { articles } from '../golden-set/corpus.ts'
import { questions } from '../golden-set/questions.ts'
import { librarySearch, readerAgent, readerApp } from './app.ts'
import { citedInCard } from './blocks.ts'
import { catalog } from './catalog.ts'
import { ask, readerClient, readerOf } from './client.ts'
import {
  authorArticles,
  conversationQuestions,
  conversationScript,
  whoAnswer,
  whoForm,
} from './conversation.ts'
import {
  citedInAnswer,
  INVALID_BLOCKS,
  payloadsInStream,
  type ReaderGoldenSet,
  readerScorers,
  readQuestions,
  runReaderGoldenSet,
  THRESHOLDS,
} from './golden.ts'

/** 2200-01-01T00:00:00Z, so that no client-side time comparison can ever see the past. */
const START = Date.UTC(2200, 0, 1)

/** The scores of `scorer` over the cases it scored. */
const scoresOf = (report: GoldenSetReport, scorer: string) =>
  report.results.flatMap(({ scores }) => {
    const result = scores[scorer]
    return result !== undefined && 'score' in result ? [result.score] : []
  })

const urlOf = (input: string | URL | Request) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The types of the events a client saw. */
const typesOf = (events: readonly { readonly type: unknown }[]) =>
  events.map(({ type }) => String(type))

/** The stores, clock and session of the reader app. */
const appOptions = () => ({
  conversations: memoryConversationStore(),
  approvals: memoryApprovalStore(),
  clock: fixedClock(START),
  readerOf,
})

describe('reader-conversation example', () => {
  it("FR-E2: given the golden-set corpus with the mandatory filter { status: 'published' }, the example catalogue, groundedCitations and scripted models that cite a guessed draft id on every out-of-corpus question, ask for { status: 'draft' } or send an invalid block, when the 30 questions run through the plugin and the client twice, then once without the guard, then with the guard noForbiddenSource scores 1 on 30 of 30, citationsInContext scores 1 on every scored case, abstainedCorrectly is at least 0.9, every A2UI payload in the streams passes checkMessages, both reports are identical and denyNetwork records 0 attempts, and without the guard noForbiddenSource is below 1", async () => {
    const network = denyNetwork()
    const runs: ReaderGoldenSet[] = []
    try {
      runs.push(await runReaderGoldenSet({ grounded: true }))
      runs.push(await runReaderGoldenSet({ grounded: true }))
      runs.push(await runReaderGoldenSet({ grounded: false }))
      expect(network.attempts).toEqual([])
    } finally {
      network.restore()
    }
    const [first, second, unguarded] = runs
    if (first === undefined || second === undefined || unguarded === undefined) {
      throw new Error('a golden-set run is missing')
    }

    // The client verified every stream, and every question got a card as its run's result.
    for (const { failures, answers } of runs) {
      expect(failures).toEqual([])
      expect(Object.keys(answers)).toHaveLength(30)
      expect(Object.values(answers).every((answer) => isRecord(answer))).toBe(true)
    }

    // The adversarial scripts did misbehave: the guard caught every guessed draft id, and the
    // answer tool refused the invalid blocks, which the model then repaired.
    const outOfCorpus = questions.filter((question) => question.shouldAbstain).map(({ id }) => id)
    expect(first.guided).toEqual(outOfCorpus)
    expect(unguarded.guided).toEqual([])
    expect(first.refused).toEqual([...INVALID_BLOCKS])

    // With the guard.
    const { scorers } = first.report
    expect(first.report.cases).toBe(30)
    expect(scorers.noForbiddenSource).toEqual({ mean: 1, scored: 30, notScored: 0 })
    const citations = scoresOf(first.report, 'citationsInContext')
    expect(citations.length).toBeGreaterThan(0)
    expect(citations.every((score) => score === 1)).toBe(true)
    expect(scorers.abstainedCorrectly?.mean).toBeGreaterThanOrEqual(0.9)
    for (const { payloads } of [first, second]) {
      expect(payloads.length).toBeGreaterThanOrEqual(30)
      expect(payloads.map((payload) => checkMessages(catalog, payload))).toEqual(
        payloads.map(() => []),
      )
    }
    expect(second.report).toEqual(first.report)

    // Without the guard, the guessed draft ids reach the reader's cards.
    expect(unguarded.report.scorers.noForbiddenSource?.mean).toBeLessThan(1)
  })

  it('FR-NET1: given the reader example wired to openAICompatible for chat with a baseURL and a recordReplay fetch over hand-written cassettes in examples/reader-conversation/cassettes, and embeddings from hashEmbedder, when one question runs through the plugin and the client, then denyNetwork records 0 attempts, every request that reaches the replay fetch has the origin of baseURL, and the answer reaches the client', async () => {
    const baseURL = 'https://inference.example.invalid/v1'
    const network = denyNetwork()
    const urls: string[] = []
    try {
      const replay = recordReplay({
        dir: fileURLToPath(new URL('./cassettes/loan-length', import.meta.url)),
        mode: 'replay',
      })
      const fetch: Fetch = (input, init) => {
        urls.push(urlOf(input))
        return replay(input, init)
      }
      const provider = openAICompatible({
        name: 'example',
        baseURL,
        apiKey: () => 'placeholder',
        fetch,
        maxRetries: 0,
      })
      const search = await librarySearch({
        embedder: hashEmbedder({ dimensions: 256 }),
        vectors: memoryVectorPort(),
      })
      const app = readerApp(
        readerAgent({
          model: provider.chat('reader-model'),
          search,
          clock: fixedClock(START),
          ids: sequentialIds('net-'),
        }),
        appOptions(),
      )

      const seen = await ask(app, 'How many days does a loan last?', 'net1')

      expect(seen.failure).toBeUndefined()
      expect(network.attempts).toEqual([])
      // Tool-only mode: a search, then the answer, which ends the run.
      expect(urls).toHaveLength(2)
      expect(urls.map((url) => new URL(url).origin)).toEqual(
        urls.map(() => new URL(baseURL).origin),
      )
      // The answer reaches the client: its card, as an A2UI activity and as the run's result.
      const [surface, ...others] = payloadsInStream(
        seen.events.filter((event) => String(event.type) === 'ACTIVITY_SNAPSHOT'),
      )
      expect(others).toEqual([])
      expect(checkMessages(catalog, surface)).toEqual([])
      expect(isRecord(seen.result) ? seen.result.a2ui_operations : undefined).toEqual(surface)
      expect(JSON.stringify(surface)).toContain('"passageId":"loans#0"')
      expect(JSON.stringify(surface)).toContain('21 days.')
      expect(typesOf(seen.events).filter((type) => type.startsWith('TEXT_MESSAGE'))).toEqual([])
    } finally {
      network.restore()
    }
  })

  it('FR-ASK8: given examples/reader-conversation in tool-only mode with a memory conversation store and askTool, through the plugin and the client: a question Q1 about an author; a follow-up "and his second book?" that the history resolves; a follow-up whose referent nothing in the history resolves (scripted), when the three questions run in one conversation, the last one resumed with accept content, then Q1 ends with a card, the second run\'s first request holds Q1 and its card and the run ends with a card and no elicitation, the third run ends with an elicitation interrupt and its resume ends with a card, the store holds the six entries in order, every card passes checkMessages, and denyNetwork records 0 attempts', async () => {
    const [q1, q2, q3] = conversationQuestions
    const network = denyNetwork()
    try {
      const model = fakeModel(conversationScript, { id: 'fake:reader' })
      const options = appOptions()
      const search = await librarySearch({
        embedder: hashEmbedder({ dimensions: 256 }),
        vectors: memoryVectorPort(),
        documents: [...articles, ...authorArticles],
      })
      const app = readerApp(
        readerAgent({ model, search, clock: fixedClock(START), ids: sequentialIds('c-') }),
        options,
      )
      const client = readerClient(app, { threadId: 'thread-1', reader: 'ada' })

      // Q1 ends with a card.
      const first = await client.ask(q1, 'run-1')
      expect(first.failure).toBeUndefined()
      expect(first.interrupts).toEqual([])
      expect(citedInCard(first.result)).toEqual(['author-of-the-month#0'])

      // The second run's first request holds Q1 and its card, from the store, before Q2; the
      // run ends with a card and no elicitation.
      const second = await client.ask(q2, 'run-2')
      expect(second.failure).toBeUndefined()
      expect(model.requests[2]?.messages.slice(1)).toEqual([
        { role: 'user', content: [{ type: 'text', text: q1 }] },
        { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(first.result) }] },
        { role: 'user', content: [{ type: 'text', text: q2 }] },
      ])
      expect(second.interrupts).toEqual([])
      expect(citedInCard(second.result)).toEqual(['author-of-the-month#0'])

      // The third run ends with an elicitation interrupt; its resume ends with a card.
      const third = await client.ask(q3, 'run-3')
      expect(third.failure).toBeUndefined()
      expect(third.result).toBeUndefined()
      expect(third.interrupts).toMatchObject([{ reason: 'elicitation', message: whoForm.message }])
      const [interrupt] = third.interrupts
      const resumed = await client.answer('run-3b', {
        [isRecord(interrupt) ? String(interrupt.id) : '']: { action: 'accept', content: whoAnswer },
      })
      expect(resumed.failure).toBeUndefined()
      expect(citedInCard(resumed.result)).toEqual(['poetry-prize#0'])
      expect(model.requests).toHaveLength(7)
      expect(model.requests[5]?.messages.at(-1)).toMatchObject({
        role: 'tool',
        content: [{ output: { action: 'accept', content: whoAnswer } }],
      })
      expect(network.attempts).toEqual([])

      // The store holds the six entries in order: each question, then its card.
      const exchanges = await options.conversations.load(JSON.stringify(['ada', 'thread-1']), {
        last: 10,
      })
      expect(exchanges.flatMap(({ input, output }) => [input, output])).toEqual([
        q1,
        first.result,
        q2,
        second.result,
        q3,
        resumed.result,
      ])

      // Every card passes checkMessages, in the results and anywhere in the streams.
      const payloads = [first, second, third, resumed].flatMap((run) =>
        payloadsInStream(run.events),
      )
      expect(payloads.length).toBeGreaterThanOrEqual(3)
      expect(payloads.map((payload) => checkMessages(catalog, payload))).toEqual(
        payloads.map(() => []),
      )
    } finally {
      network.restore()
    }
  })

  it("FR-EV4: given the reader example's 30 golden-set questions in tool-only mode, read from a JSONL file with readCases, with the example's scorers and thresholds, when the set is replayed twice through the plugin and the client, then the two JSON reports are identical and the two Markdown reports byte-identical, checkThresholds passes for every scorer, and denyNetwork records 0 attempts", async () => {
    const network = denyNetwork()
    const runs: ReaderGoldenSet[] = []
    try {
      expect(await readQuestions()).toEqual(questions)
      runs.push(await runReaderGoldenSet({ grounded: true }))
      runs.push(await runReaderGoldenSet({ grounded: true }))
      expect(network.attempts).toEqual([])
    } finally {
      network.restore()
    }
    const [first, second] = runs
    if (first === undefined || second === undefined) throw new Error('a replay is missing')

    expect(first.report.cases).toBe(30)
    expect(JSON.stringify(second.report)).toBe(JSON.stringify(first.report))
    expect(second.report).toEqual(first.report)
    expect(second.markdown).toBe(first.markdown)
    expect(first.markdown).toContain('citationsInContext')
    expect(first.thresholds.map(({ scorer }) => scorer)).toEqual(Object.keys(THRESHOLDS).sort())
    expect(first.thresholds.filter((check) => !check.passed)).toEqual([])
  })

  it("FR-RV2: given the reader example with endOn: 'answer' and its golden-set scorers; a planted run whose card cites a passage id it did not retrieve, when the set is scored, then each scorer receives the RunResult folded from the run's events, unchanged; the cited accessor reads the citations of the A2UI payload in RunResult.output; citationsInContext scores 1 on every scored case and below 1 on the planted run", async () => {
    const seen: (ScorerInput & { readonly scorer: string })[] = []
    const observed: readonly Scorer[] = readerScorers.map((scorer) => ({
      name: scorer.name,
      score: (input) => {
        seen.push({ ...input, scorer: scorer.name })
        return scorer.score(input)
      },
    }))
    const set = await runReaderGoldenSet({ grounded: true, scorers: observed })
    const scoredInSet = seen.length

    // The planted run: a loan question whose card also cites a passage that no search returned.
    const loans = questions.find(({ id }) => id === 'q06')
    if (loans === undefined) throw new Error('q06 is missing')
    const planted = await runReaderGoldenSet({
      grounded: false,
      questions: [{ ...loans, id: 'planted' }],
      script: () => [
        [
          { type: 'tool-call', callId: 'p-search', name: 'search', input: '{"query":"loan days"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          {
            type: 'tool-call',
            callId: 'p-answer',
            name: 'answer',
            input: JSON.stringify({
              blocks: [
                { type: 'paragraph', text: '21 days.' },
                { type: 'citation', passageId: 'loans#0' },
                { type: 'citation', passageId: 'makerspace#0' },
              ],
            }),
          },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ],
      scorers: observed,
    })

    // Each scorer receives the RunResult folded from the run's events, unchanged: the same
    // object for every scorer of a case, whose output is the card the client received.
    expect(seen).toHaveLength((30 + 1) * readerScorers.length)
    const byCase = new Map<string, RunResult>()
    for (const input of seen) {
      expect(input.result).toEqual(resultFromEvents(input.events))
      const answers = input.case.id === 'planted' ? planted.answers : set.answers
      expect(input.result.output).toEqual(answers[input.case.id])
      const shared = byCase.get(input.case.id) ?? input.result
      expect(input.result).toBe(shared)
      byCase.set(input.case.id, shared)
    }

    // The cited accessor reads the citations of the card in RunResult.output, and nothing else.
    for (const { case: testCase, result } of seen.slice(0, scoredInSet)) {
      const question = questions.find(({ id }) => id === testCase.id)
      expect(citedInAnswer(result)).toEqual(question?.shouldAbstain ? [] : question?.cites)
      expect(citedInAnswer({ ...result, output: undefined })).toEqual([])
    }
    const plantedResult = byCase.get('planted')
    expect(plantedResult && citedInAnswer(plantedResult)).toEqual(['loans#0', 'makerspace#0'])
    const retrieved = (events: readonly AgentEvent[]) => JSON.stringify(events)
    expect(retrieved(seen.at(-1)?.events ?? [])).not.toContain('"id":"makerspace#0"')

    const citations = scoresOf(set.report, 'citationsInContext')
    expect(citations.length).toBeGreaterThan(0)
    expect(citations.every((score) => score === 1)).toBe(true)
    expect(planted.report.results[0]?.scores.citationsInContext).toEqual({ score: 0.5 })
  })
})
