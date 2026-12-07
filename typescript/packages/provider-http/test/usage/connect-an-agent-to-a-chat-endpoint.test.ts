// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: connect an agent to a chat-completions endpoint, with a key the application reads
// from its secret store at each request. Guide: docs/guides/provider-http.md, "A complete program".
//
// The endpoint is an in-memory server passed as `fetch`, so the program runs offline. In an
// application, leave `fetch` out: the adapter then uses the global `fetch`.
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { type Fetch, httpProvider } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

// Your secret store, read at every request. A fake value: never a real key in code.
const secrets = new Map([['INFERENCE_API_KEY', 'fake-key']])
const readSecret = (name: string): string => secrets.get(name) ?? ''

/** One server-sent event of the chat-completions streaming format. */
const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const stream = (events: readonly string[]) =>
  new Response([...events, 'data: [DONE]\n\n'].join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

const orderStatus: Tool = {
  name: 'order_status',
  description: 'Look up the delivery status of an order by its id.',
  inputSchema: { type: 'object', properties: { orderId: { type: 'string' } } },
  effect: 'read',
  execute: () => ({ orderId: 'A-1001', status: 'shipped' }),
}

describe('connect an agent to a chat endpoint', () => {
  it('given a chat endpoint, an application key and an agent with one tool, when the agent runs, then it calls the tool, answers from its result and sums the usage the endpoint reported for both model calls; the retry options apply to each model call of the run; with a key the endpoint refuses (401), the run ends with run.error holding the provider error after a single request', async () => {
    type ChatBody = { readonly messages: readonly { readonly role: string }[] }
    const requests: { url: string; authorization: string | null; body: ChatBody }[] = []
    const endpoint: Fetch = async (input, init) => {
      const request = new Request(input, init)
      const body: ChatBody = await request.json()
      requests.push({ url: request.url, authorization: request.headers.get('authorization'), body })
      const sawTool = body.messages.some((message) => message.role === 'tool')
      if (sawTool) {
        return stream([
          chunk({ choices: [{ index: 0, delta: { content: 'Order A-1001 ' } }] }),
          chunk({ choices: [{ index: 0, delta: { content: 'has shipped.' } }] }),
          chunk({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 150, completion_tokens: 6 },
          }),
        ])
      }
      // The tool call arrives in fragments, keyed by index; some servers repeat the usage so far.
      const fragment = (call: object) =>
        chunk({
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...call }] } }],
          usage: { prompt_tokens: 100, completion_tokens: 1 },
        })
      return stream([
        fragment({ id: 'call_1', type: 'function', function: { name: 'order_status' } }),
        fragment({ function: { arguments: '{"orderId":' } }),
        fragment({ function: { arguments: '"A-1001"}' } }),
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 100, completion_tokens: 12 },
        }),
      ])
    }

    const provider = httpProvider({
      name: 'shop-inference',
      baseURL: 'https://inference.example.com/v1',
      apiKey: () => readSecret('INFERENCE_API_KEY'),
      fetch: endpoint,
    })
    const assistant = defineAgent({
      name: 'order-assistant',
      instructions: 'Answer questions about orders with order_status.',
      model: provider.chat('support-model'),
      tools: [orderStatus],
      budget: { maxSteps: 4, maxOutputTokens: 1_000 },
    })

    const run = assistant.run('Where is order A-1001?')
    const events: AgentEvent[] = []
    for await (const event of run) events.push(event)
    const result = await run.result

    expect(events[0]).toMatchObject({ type: 'run.started', model: 'shop-inference:support-model' })
    expect(events.find((event) => event.type === 'tool.call')).toMatchObject({
      call: { name: 'order_status', input: '{"orderId":"A-1001"}' },
    })
    expect(result).toMatchObject({
      stopReason: 'end',
      output: 'Order A-1001 has shipped.',
      usage: { inputTokens: 250, outputTokens: 18 },
    })
    // Usage holds no total, because lugos only counts what the endpoint reports: an application
    // that wants one (for a quota or a bill) adds input and output tokens itself.
    const { inputTokens, outputTokens } = result.usage
    expect(inputTokens + outputTokens).toBe(268)

    // What went over the wire: the key as a bearer token, the tool, the budget, and usage asked for.
    expect(requests.map(({ url }) => url)).toEqual([
      'https://inference.example.com/v1/chat/completions',
      'https://inference.example.com/v1/chat/completions',
    ])
    expect(requests.map(({ authorization }) => authorization)).toEqual([
      'Bearer fake-key',
      'Bearer fake-key',
    ])
    expect(requests[0]?.body).toMatchObject({
      model: 'support-model',
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 1_000,
      tool_choice: 'auto',
      tools: [{ type: 'function', function: { name: 'order_status' } }],
    })
    expect(requests[1]?.body.messages.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"orderId":"A-1001","status":"shipped"}',
    })

    // The provider options apply to every model call the agent makes: with maxRetries and sleep,
    // a 503 before each of the two model calls is retried, and the run ends as before.
    let attempts = 0
    const busyFirst: Fetch = async (input, init) => {
      attempts += 1
      return attempts % 2 === 1 ? new Response('busy', { status: 503 }) : endpoint(input, init)
    }
    const waits: number[] = []
    const patient = defineAgent({
      name: 'order-assistant',
      model: httpProvider({
        baseURL: 'https://inference.example.com/v1',
        apiKey: () => readSecret('INFERENCE_API_KEY'),
        fetch: busyFirst,
        maxRetries: 1,
        random: () => 0, // no jitter
        sleep: async (ms) => {
          waits.push(ms)
        },
      }).chat('support-model'),
      tools: [orderStatus],
      budget: { maxSteps: 4 },
    })
    const retried = await patient.run('Where is order A-1001?').result
    expect(retried).toMatchObject({ stopReason: 'end', output: 'Order A-1001 has shipped.' })
    expect(attempts).toBe(4)
    expect(waits).toEqual([500, 500])

    // The error a user meets most: the endpoint refuses the key (401). It is not retried, and the
    // run ends with run.error holding the provider error.
    let refused = 0
    const refusing: Fetch = async () => {
      refused += 1
      return new Response(JSON.stringify({ error: { message: 'invalid key', type: 'auth' } }), {
        status: 401,
      })
    }
    const rejected = defineAgent({
      name: 'order-assistant',
      model: httpProvider({
        baseURL: 'https://inference.example.com/v1',
        apiKey: () => 'wrong-key',
        fetch: refusing,
      }).chat('support-model'),
      budget: { maxSteps: 2 },
    })

    const failed = await rejected.run('Where is order A-1001?').result

    expect(refused).toBe(1)
    expect(failed.stopReason).toBeUndefined()
    expect(failed.error).toMatchObject({
      name: 'ProviderError',
      code: 'provider_error',
      message: 'invalid key',
    })
  })
})
