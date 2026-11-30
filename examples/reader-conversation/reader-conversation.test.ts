// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-E2 and FR-NET1: the reader conversation runs offline end to end, through the Elysia plugin
// and the official AG-UI client, first with adversarial scripted models, then with the real
// OpenAI-compatible adapter over hand-written cassettes.
import { fileURLToPath } from 'node:url'
import { checkMessages } from '@lugos/a2ui'
import type { GoldenSetReport } from '@lugos/evals'
import { openAICompatible } from '@lugos/provider-openai-compatible'
import {
  type Fetch,
  fixedClock,
  hashEmbedder,
  memoryVectorPort,
  recordReplay,
  sequentialIds,
} from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { questions } from '../golden-set/questions.ts'
import { librarySearch, readerAgent, readerApp } from './app.ts'
import { catalog } from './catalog.ts'
import { ask } from './client.ts'
import {
  INVALID_BLOCKS,
  payloadsInStream,
  type ReaderGoldenSet,
  runReaderGoldenSet,
} from './golden.ts'

/** The scores of `scorer` over the cases it scored. */
const scoresOf = (report: GoldenSetReport, scorer: string) =>
  report.results.flatMap(({ scores }) => {
    const result = scores[scorer]
    return result !== undefined && 'score' in result ? [result.score] : []
  })

const urlOf = (input: string | URL | Request) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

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

    // The client verified every stream, and every question got an answer.
    for (const { failures, answers } of runs) {
      expect(failures).toEqual([])
      expect(Object.keys(answers)).toHaveLength(30)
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

    // Without the guard, the guessed draft ids reach the reader's surfaces.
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
          clock: fixedClock(Date.UTC(2200, 0, 1)),
          ids: sequentialIds('net-'),
        }),
      )

      const seen = await ask(app, 'How many days does a loan last?', 'net1')

      expect(seen.failure).toBeUndefined()
      expect(network.attempts).toEqual([])
      expect(urls).toHaveLength(3)
      expect(urls.map((url) => new URL(url).origin)).toEqual(
        urls.map(() => new URL(baseURL).origin),
      )
      // The answer reaches the client: its surface, as an A2UI activity, and the closing text.
      const [surface, ...others] = payloadsInStream(
        seen.events.filter((event) => String(event.type) === 'ACTIVITY_SNAPSHOT'),
      )
      expect(others).toEqual([])
      expect(checkMessages(catalog, surface)).toEqual([])
      expect(JSON.stringify(surface)).toContain('"passageId":"loans#0"')
      expect(JSON.stringify(surface)).toContain('21 days.')
      expect(seen.answer).toBe('The answer is on the card.')
    } finally {
      network.restore()
    }
  })
})
