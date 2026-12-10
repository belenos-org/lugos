// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/cache-keys.json` (ADR 0021 §4, ADR 0026 §5; FR-PMD23): the default keys of `cachedModel`
// for requests with media, under the rule and in the form of the wave-3 `models/cache-keys.json`
// (`wave3/digests.ts`), which stays as it is. Each scenario's `setup` is a run of `support.ts`:
// the wave-3 vocabulary, whose `input` may be parts and whose tool calls may return tool content.
// Its agent's model is `cachedModel(port, cache)` with the default key, over the scripted port of
// `setup.model` and a cache that always misses. Each entry of `calls` is one model call, in
// order: `request`, the text `JSON.stringify([port.id, request without signal])` the reference
// hashes, and `key`, the lowercase hex SHA-256 of its UTF-8, as `cache.get` received it.
import type { ModelPort } from '@lugos/core'
import { cachedModel, type ModelCache } from '@lugos/models'
import { scripted } from '../events.ts'
import {
  agentOf,
  type MediaRun,
  PDF,
  PNG,
  sha256,
  stubTool,
  text,
  textReply,
  toolReply,
} from './support.ts'

const SOURCE = 'packages/models/test/acceptance/cached-model.test.ts'
const TITLE =
  'FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex digest of JSON.stringify([port.id, request without signal])'

const agent = (name: string, tools: MediaRun['agent']['tools'] = []): MediaRun['agent'] => ({
  name,
  instructions: 'Describe what you see.',
  budget: { maxSteps: 2 },
  tools,
  clock: { start: 1_000, step: 1 },
})

const SCENARIOS: readonly {
  readonly name: string
  readonly d9: false
  readonly setup: MediaRun
}[] = [
  {
    name: 'an inline image in the input',
    d9: false,
    setup: {
      agent: agent('viewer'),
      model: { id: 'scripted:inline', turns: [textReply('A one-pixel image.')] },
      ids: { prefix: 'run-' },
      input: [text('What is this?'), PNG],
    },
  },
  {
    name: 'an image and a PDF by URL in the input',
    d9: false,
    setup: {
      agent: agent('viewer'),
      model: { id: 'scripted:urls', turns: [textReply('A chart and a report.')] },
      ids: { prefix: 'run-' },
      input: [
        text('Compare these.'),
        { type: 'image', mediaType: 'image/webp', url: 'https://example.test/chart.webp?sig=x' },
        { type: 'file', mediaType: 'application/pdf', url: 'https://example.test/report.pdf' },
      ],
    },
  },
  {
    name: 'a tool returning tool content with an image and a PDF',
    d9: false,
    setup: {
      agent: agent('plotter', [
        stubTool('plot', {
          'call-1': { content: [text('Chart:'), PNG, PDF], output: { bars: 3 } },
        }),
      ]),
      model: {
        id: 'scripted:content',
        turns: [toolReply('call-1', 'plot', { year: 2026 }), textReply('Three bars.')],
      },
      ids: { prefix: 'run-' },
      input: 'Plot the sales.',
    },
  },
]

/** The port `inner`, recording the text the default key hashes for each request it streams. */
function recording(inner: ModelPort, requests: string[]): ModelPort {
  return {
    id: inner.id,
    stream(request) {
      const { signal: _signal, ...rest } = request
      requests.push(JSON.stringify([inner.id, rest]))
      return inner.stream(request)
    },
  }
}

/** The fixture file. */
export async function cacheKeysFile(pin: string) {
  const scenarios = []
  for (const scenario of SCENARIOS) {
    const { setup } = scenario
    const requests: string[] = []
    const keys: string[] = []
    const cache: ModelCache = {
      get: async (key) => {
        keys.push(key)
        return undefined
      },
      set: async () => {},
    }
    const model = cachedModel(
      recording(scripted(setup.model.id, setup.model.turns), requests),
      cache,
    )
    const result = await agentOf(setup, [], model).run(setup.input).result
    if (result.stopReason !== 'end') throw new Error(`${scenario.name}: ${result.stopReason}`)
    if (keys.length !== requests.length || keys.length !== setup.model.turns.length) {
      throw new Error(`${scenario.name}: ${keys.length} keys for ${requests.length} requests`)
    }
    const calls = requests.map((request, index) => {
      const key = keys[index] ?? ''
      if (sha256(request) !== key) throw new Error(`${scenario.name}: call ${index} key differs`)
      return { request, key }
    })
    scenarios.push({ ...scenario, calls })
  }
  return { fixture: 'cache-keys', version: 1, pin, source: SOURCE, title: TITLE, scenarios }
}
