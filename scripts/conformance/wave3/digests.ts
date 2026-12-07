// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The digest fixture `models/cache-keys.json` (ADR 0021, section 3; FR-PRT4, FR-PRT6): the
// default keys of `cachedModel` for the model calls of scripted runs, as the reference core
// builds each request. Each scenario's `setup` is a run in the vocabulary of `runs.ts`; its
// agent's model is `cachedModel(port, cache)` with the default key, over the scripted port of
// `setup.model` and a cache that always misses. Each entry of `calls` is one model call, in
// order: `request`, the text `JSON.stringify([port.id, request without signal])` the reference
// hashes, and `key`, the lowercase hex SHA-256 of its UTF-8, as `cache.get` received it. A port
// replays the scenario with its own core and compares each key (and request text). Every
// caller JSON value (tool schemas, tool inputs and outputs) has sorted keys, but in the scenario
// marked `d9` (D-9).
import { createHash } from 'node:crypto'
import type { JsonValue, ModelPort } from '@lugos/core'
import { cachedModel, type ModelCache } from '@lugos/models'
import { agentOf, modelOf, type RunSetup, text, textReply, toolReply } from './runs.ts'

const SOURCE = 'packages/models/test/acceptance/cached-model.test.ts'
const TITLE =
  'FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex digest of JSON.stringify([port.id, request without signal])'

export type CacheKeyScenario = {
  readonly name: string
  readonly d9: boolean
  readonly setup: RunSetup
  readonly calls: readonly { readonly request: string; readonly key: string }[]
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

const lookup = (
  schema: { readonly [key: string]: JsonValue },
  calls: RunSetup['agent']['tools'][number]['calls'],
) => ({
  name: 'lookup',
  description: 'Looks up the weather of a city.',
  inputSchema: schema,
  effect: 'read' as const,
  calls,
})

const SCENARIOS: readonly Omit<CacheKeyScenario, 'calls'>[] = [
  {
    name: 'a text run with instructions',
    d9: false,
    setup: {
      agent: {
        name: 'assistant',
        instructions: 'Answer in one sentence.',
        budget: { maxSteps: 2 },
        tools: [],
        clock: { start: 1_000, step: 1 },
      },
      model: { id: 'scripted:text', turns: [textReply('Lyon is in France.')] },
      ids: { prefix: 'run-' },
      input: 'Where is Lyon?',
    },
  },
  {
    name: 'a tool loop with an output limit and tool choice auto',
    d9: false,
    setup: {
      agent: {
        name: 'weather',
        instructions: 'Use the lookup tool.',
        budget: { maxSteps: 4, maxOutputTokens: 500 },
        toolChoice: 'auto',
        tools: [
          lookup(
            {
              properties: { city: { description: 'The city.', type: 'string' } },
              required: ['city'],
              type: 'object',
            },
            { 'call-1': { value: { city: 'Lyon', temperature: 12, unit: 'C' } } },
          ),
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:tools',
        turns: [toolReply('call-1', 'lookup', { city: 'Lyon' }), textReply('It is 12 °C in Lyon.')],
      },
      ids: { prefix: 'run-' },
      input: 'What is the weather in Lyon? Café, s’il vous plaît.',
    },
  },
  {
    name: 'a tool error result, then an end tool under tool choice required',
    d9: false,
    setup: {
      agent: {
        name: 'weather',
        budget: { maxSteps: 4 },
        toolChoice: 'required',
        endOn: 'finish',
        tools: [
          lookup(
            { properties: { city: { type: 'string' } }, type: 'object' },
            { 'call-1': { error: { code: 'tool_failed', message: 'The service is down.' } } },
          ),
          {
            name: 'finish',
            description: 'Gives the final answer.',
            inputSchema: { properties: { answer: { type: 'string' } }, type: 'object' },
            effect: 'read',
            calls: { 'call-2': { value: { answer: 'unknown' } } },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:errors',
        turns: [
          toolReply('call-1', 'lookup', { city: 'Oslo' }),
          toolReply('call-2', 'finish', { answer: 'unknown' }),
        ],
      },
      ids: { prefix: 'run-' },
      input: 'Weather in Oslo?',
    },
  },
  {
    name: 'a tool schema, input and output whose keys are not sorted (D-9)',
    d9: true,
    setup: {
      agent: {
        name: 'weather',
        budget: { maxSteps: 4 },
        tools: [
          lookup(
            { type: 'object', required: ['city'], properties: { city: { type: 'string' } } },
            { 'call-1': { value: { unit: 'C', temperature: 12, city: 'Lyon' } } },
          ),
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:unsorted',
        turns: [
          toolReply('call-1', 'lookup', { units: 'metric', city: 'Lyon' }),
          textReply('It is 12 °C.'),
        ],
      },
      ids: { prefix: 'run-' },
      input: 'Weather in Lyon?',
    },
  },
]

/** The port `inner`, recording the text the default key hashes for each request it streams. */
function recording(inner: ModelPort, requests: string[]): ModelPort {
  return {
    id: inner.id,
    stream(request) {
      const { signal: _signal, ...rest } = request
      requests.push(text([inner.id, rest]))
      return inner.stream(request)
    },
  }
}

/** The scenarios, each run through `cachedModel` with the default key and a missing cache. */
export async function cacheKeyScenarios(): Promise<CacheKeyScenario[]> {
  const scenarios: CacheKeyScenario[] = []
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
    const model = cachedModel(recording(modelOf(setup.model), requests), cache)
    const result = await agentOf(setup.agent, model, setup.ids.prefix).run(setup.input).result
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
  return scenarios
}

/** The fixture file. */
export async function cacheKeysFile(pin: string) {
  return {
    fixture: 'cache-keys',
    version: 1,
    pin,
    source: SOURCE,
    title: TITLE,
    scenarios: await cacheKeyScenarios(),
  }
}
