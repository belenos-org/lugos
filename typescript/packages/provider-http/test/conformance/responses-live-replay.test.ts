// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The live Open Responses session of M7 (test/live/responses.live.ts, Q1, 2 Dec), replayed offline
// from the cassettes it recorded against Scaleway Generative APIs under test/cassettes/live-m7/.
// Each test sends the exact request the live case sent, so recordReplay matches it, and asserts
// what the real server returned: the chat model is refused on /v1/responses, and gpt-oss-120b
// accepts a system input item, a tool loop with function_call_output, a named tool_choice and
// max_output_tokens below 16.
import { fileURLToPath } from 'node:url'
import {
  defineAgent,
  type ModelPort,
  type ModelStreamPart,
  type Tool,
  type ToolChoice,
} from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.scaleway.ai/v1'
const MODEL = 'gpt-oss-120b'
const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'
const SYSTEM = 'You are a terse assistant. Answer in one short sentence.'
const QUESTION = 'What is the weather in Paris?'
const WEATHER_SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
}

/** A provider over the live cassettes of one case. */
function replayCase(name: string) {
  const dir = fileURLToPath(new URL(`../cassettes/live-m7/${name}`, import.meta.url))
  const fetch = recordReplay({ dir, mode: 'replay' })
  return httpProvider({ name: 'scaleway', baseURL, apiKey: () => 'test', fetch })
}

/** The same model call the live case made, collected part by part. */
async function stream(
  model: ModelPort,
  options: { readonly maxOutputTokens?: number; readonly toolChoice?: ToolChoice },
): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream({
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: [{ type: 'text', text: QUESTION }] },
    ],
    tools:
      options.toolChoice === undefined
        ? []
        : [
            {
              name: 'get_weather',
              description: 'Gives the weather of a city.',
              inputSchema: WEATHER_SCHEMA,
            },
          ],
    toolChoice: options.toolChoice ?? 'auto',
    responseFormat: { type: 'text' },
    ...(options.maxOutputTokens === undefined ? {} : { maxOutputTokens: options.maxOutputTokens }),
    temperature: 0,
    signal: new AbortController().signal,
  })) {
    parts.push(part)
  }
  return parts
}

const text = (parts: readonly ModelStreamPart[]) =>
  parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('')

describe('the live Open Responses session against Scaleway, replayed (M7 Q1)', () => {
  it('route on a chat model: the 422 route_not_supported becomes one error part', async () => {
    const parts = await stream(replayCase('route-chat-model').responses(CHAT_MODEL), {})
    expect(parts).toHaveLength(1)
    const [part] = parts
    expect(part?.type).toBe('error')
    const error = part?.type === 'error' ? part.error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect((error as ProviderError).message).toContain('is not supported for model')
  })

  it('text: a system input item and a question give text and finish stop', async () => {
    const parts = await stream(replayCase('text').responses(MODEL), {})
    expect(text(parts)).toContain('Paris')
    expect(parts.at(-1)).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
      usage: {
        inputTokens: 93,
        outputTokens: 95,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        reasoningTokens: 65,
      },
    })
  })

  it('tool loop: function_call_output is accepted and the agent answers from it', async () => {
    const inputs: unknown[] = []
    const weather: Tool = {
      name: 'get_weather',
      description: 'Gives the weather of a city.',
      inputSchema: WEATHER_SCHEMA,
      effect: 'read',
      execute: (input) => {
        inputs.push(input)
        return { city: 'Paris', sky: 'sunny', celsius: 21 }
      },
    }
    const base = replayCase('tool-loop').responses(MODEL)
    const agent = defineAgent({
      name: 'live-responses',
      model: { id: base.id, stream: (request) => base.stream({ ...request, temperature: 0 }) },
      instructions: `${SYSTEM} Use the get_weather tool, then answer from its result.`,
      tools: [weather],
      budget: { maxSteps: 3, maxOutputTokens: 300 },
      clock: fixedClock(Date.UTC(2026, 11, 2)),
      ids: sequentialIds('tool-loop-'),
    })
    const result = await agent.run(QUESTION).result
    expect(result.stopReason).toBe('end')
    expect(inputs).toEqual([{ city: 'Paris' }])
    // The model separates the number and the unit with a narrow no-break space (U+202F).
    expect(result.output).toBe('Paris is sunny and 21\u202f°C.')
  })

  it('named tool_choice: the named tool is called and the finish is tool-calls', async () => {
    const parts = await stream(replayCase('tool-choice-named').responses(MODEL), {
      toolChoice: { type: 'tool', name: 'get_weather' },
    })
    const calls = parts.filter((part) => part.type === 'tool-call')
    expect(calls.map((call) => call.type === 'tool-call' && call.name)).toEqual(['get_weather'])
    expect(parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'completed' },
    })
  })

  it('max_output_tokens 8: accepted below 16, and the reply ends with length', async () => {
    const parts = await stream(replayCase('max-output-tokens-8').responses(MODEL), {
      maxOutputTokens: 8,
    })
    expect(parts.at(-1)).toEqual({
      type: 'finish',
      finishReason: { unified: 'length', raw: 'max_output_tokens' },
      usage: {
        inputTokens: 93,
        outputTokens: 8,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        reasoningTokens: 5,
      },
    })
  })
})
