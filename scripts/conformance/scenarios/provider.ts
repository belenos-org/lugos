// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// One agent run per wire format of `@lugos/provider-http` (ADR 0018, section 4): chat completions,
// Responses and Messages, each through the reference's own cassettes, replayed in place. Each
// scenario sends the exact requests its reference test sends, so that the cassettes match.
import { join } from 'node:path'
import { defineAgent, type Tool } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'
import { recordReplay } from '@lugos/testing'
import { repositoryLayout } from '../../lib/layout.ts'
import type { CodeScenario } from '../events.ts'

/** The TypeScript tree, where the cassette identities below are rooted (ADR 0019 §2). */
const root = repositoryLayout().typescript
const CASSETTES = 'packages/provider-http/test/cassettes'
const replay = (folder: string) =>
  recordReplay({ dir: join(root, CASSETTES, folder), mode: 'replay' })
const objectOf = (key: string) => ({
  type: 'object',
  properties: { [key]: { type: 'string' } },
  required: [key],
})

export const PROVIDER: readonly CodeScenario[] = [
  {
    driver: 'code',
    source: 'packages/provider-http/test/conformance/live-replay.test.ts',
    case: 'chat-tool',
    title:
      'given the live chat-tool cassettes, when the agent runs, then it calls get_weather with the recorded input, ends with the recorded answer and sums the usage of both model calls',
    exact: true,
    setup: {
      ids: { prefix: 'live-' },
      clock: { start: Date.UTC(2026, 10, 30), step: 0 },
      cassette: `${CASSETTES}/live/chat-tool`,
      format: 'chat',
    },
    async run(harness) {
      const provider = httpProvider({
        name: 'scaleway',
        baseURL: 'https://api.scaleway.ai/00000000-0000-4000-8000-000000000000/v1',
        apiKey: () => 'test',
        fetch: replay('live/chat-tool'),
      })
      const getWeather: Tool = {
        name: 'get_weather',
        description: 'The current weather in a city. The only source of weather data.',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
        effect: 'read',
        execute: () => ({ condition: 'light rain', temperatureC: 9 }),
      }
      const agent = defineAgent({
        name: 'live-smoke',
        instructions:
          'You have no weather knowledge of your own: always call get_weather before answering. Answer in one short sentence.',
        model: provider.chat('mistral-small-3.2-24b-instruct-2506'),
        tools: [harness.gate(getWeather)],
        budget: { maxSteps: 3, maxOutputTokens: 200 },
        ...harness.settings(Date.UTC(2026, 10, 30), 0, 'live-'),
      })
      await harness.record(agent.run('What is the weather in Paris right now?'))
    },
  },
  {
    driver: 'code',
    source: 'packages/provider-http/test/acceptance/responses.test.ts',
    case: 'agent-run',
    title:
      'FR-OR10: given an agent with the responses model over cassettes, one tool get_weather, a system instruction and a script of two model calls, when it runs, then it ends end with the second text, the second request holds the system item, the user message, the function_call item and its function_call_output in order with store: false, and denyNetwork records 0 attempts',
    exact: true,
    setup: {
      ids: { prefix: 'id-' },
      clock: { start: 0, step: 0 },
      cassette: `${CASSETTES}/responses-agent`,
      format: 'responses',
    },
    async run(harness) {
      const provider = httpProvider({
        baseURL: 'https://api.example.invalid/v1',
        apiKey: () => 'test-key',
        sleep: async () => {},
        random: () => 0.5,
        fetch: replay('responses-agent'),
      })
      const getWeather: Tool = {
        name: 'get_weather',
        description: 'The current weather in a city.',
        inputSchema: objectOf('city'),
        effect: 'read',
        execute: () => ({ sky: 'clear', temp: 18 }),
      }
      const agent = defineAgent({
        name: 'weather',
        instructions: 'You report the weather.',
        model: provider.responses('m'),
        tools: [harness.gate(getWeather)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 0, 'id-'),
      })
      await harness.record(agent.run('Weather in Paris?'))
    },
  },
  {
    driver: 'code',
    source: 'packages/provider-http/test/acceptance/messages.test.ts',
    case: 'blocks-two-steps',
    title:
      'FR-MSG4: given a reply with a thinking block, a text block, a redacted_thinking block, a tool_use whose partial_json comes in three deltas, a thinking block and a tool_use with no delta, when the stream is read and a second step runs, then it yields three provider-data parts, a text-delta per delta and two tool-call parts, the second with input {}, and the second request sends the blocks back in their order, each thinking block unchanged',
    exact: true,
    parallel: 2,
    setup: {
      ids: { prefix: 'id-' },
      clock: { start: 0, step: 0 },
      cassette: `${CASSETTES}/messages-blocks`,
      format: 'messages',
    },
    async run(harness) {
      const provider = httpProvider({
        name: 'p',
        baseURL: 'https://api.example.invalid/v1',
        apiKey: () => 'test-key',
        fetch: replay('messages-blocks'),
      })
      const tool = (name: string, key: string, output: Record<string, string>): Tool => ({
        name,
        description:
          name === 'get_weather'
            ? 'The current weather in a city.'
            : 'The current time in a time zone.',
        inputSchema: objectOf(key),
        effect: 'read',
        execute: () => output,
      })
      const agent = defineAgent({
        name: 'weather',
        instructions: 'You report the weather.',
        model: provider.messages('m', { maxTokens: 512 }),
        tools: [
          harness.gate(tool('get_weather', 'city', { sky: 'clear' })),
          harness.gate(tool('get_time', 'tz', { time: '12:00' })),
        ],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 0, 'id-'),
      })
      await harness.record(agent.run('Weather and time in Paris?'))
    },
  },
]
