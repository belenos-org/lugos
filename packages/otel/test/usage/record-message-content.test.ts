// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: record message content in spans, for a tracing backend allowed to hold it.
// Content is off by default (docs/guides/otel.md, "The steps", step 6): spans then hold no input,
// output, tool arguments or tool results. With content: 'span', the agent span holds the run's
// input and output and each tool span the tool call's arguments and result. This page shows a
// structured output, and what is never recorded: system instructions, error messages and
// provider data.
import { defineAgent, type Tool, toolError } from '@lugos/core'
import { type TraceOptions, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

type Answer = { readonly status: string }
const answer = {
  schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
  validate: {
    '~standard': {
      version: 1 as const,
      vendor: 'support-app',
      validate: (value: unknown) =>
        typeof value === 'object' &&
        value !== null &&
        'status' in value &&
        typeof value.status === 'string'
          ? { value: { status: value.status } }
          : { issues: [{ message: 'status must be a string' }] },
    },
  },
}

/** The attributes that hold message content, recorded only with content: 'span'. */
const CONTENT_KEYS = [
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.system_instructions',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
]

/** Runs the support agent traced with `content`, and returns its result and its spans. */
async function supportRun(content: TraceOptions['content']) {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  const lookup: Tool = {
    name: 'lookup_order',
    description: 'Look up an order.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: () => ({ found: 'shipped' }),
  }
  const audit: Tool = {
    ...lookup,
    name: 'audit',
    execute: () => toolError('tool_failed', 'audit log of user u-1 is down'),
  }
  const agent = defineAgent({
    name: 'support',
    instructions: 'Answer in JSON. Internal policy P-7.',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{"id":"A-1"}' },
        { type: 'tool-call', callId: 'c2', name: 'audit', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: '{"status":' },
        { type: 'text-delta', delta: '"shipped"}' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [lookup, audit],
    output: answer,
    budget: { maxSteps: 4 },
  })
  const tracer = provider.getTracer('support-app')
  // Leave `content` out, or set it to 'none', to record no content: the default.
  const traced = tracedAgent(agent, content === undefined ? { tracer } : { tracer, content })
  const result = await traced.run('Where is order A-1?').result
  await provider.forceFlush()
  return { result, spans: exporter.getFinishedSpans() }
}

/** Every text a span exposes: its attributes, its events and its status description. */
const texts = (spans: readonly ReadableSpan[]): string =>
  JSON.stringify(spans.map((span) => [span.attributes, span.events, span.status]))

describe('record message content', () => {
  it("FR-OT4: given an agent with a structured output traced with the default options, then with content 'span', when each run ends, then by default no span holds a content attribute nor any of the run's text; with 'span' the agent span records the input and the output as its JSON text and the tool span the parsed arguments and the result, and never the instructions nor an error message", async () => {
    // By default: the spans' shape and outcomes, never the conversation.
    for (const content of [undefined, 'none'] as const) {
      const quiet = await supportRun(content)
      expect(quiet.spans).toHaveLength(5)
      for (const span of quiet.spans) {
        for (const key of CONTENT_KEYS) expect(span.attributes[key]).toBeUndefined()
      }
      for (const text of ['Where is order', 'A-1', 'shipped', 'P-7', 'u-1'])
        expect(texts(quiet.spans)).not.toContain(text)
    }

    // With content: 'span'.
    const { result, spans } = await supportRun('span')
    const typed: Answer | undefined = result.output
    expect(typed).toEqual({ status: 'shipped' })
    const named = (name: string) => spans.find((span) => span.name === name)

    expect(named('invoke_agent support')?.attributes).toMatchObject({
      'gen_ai.input.messages': [
        { role: 'user', parts: [{ type: 'text', content: 'Where is order A-1?' }] },
      ],
      // A structured output is recorded as its JSON text.
      'gen_ai.output.messages': [
        { role: 'assistant', parts: [{ type: 'text', content: '{"status":"shipped"}' }] },
      ],
    })
    expect(named('execute_tool lookup_order')?.attributes).toMatchObject({
      'gen_ai.tool.call.arguments': { id: 'A-1' }, // parsed, not the model's raw text
      'gen_ai.tool.call.result': { found: 'shipped' },
    })
    expect(named('execute_tool audit')?.attributes['error.type']).toBe('tool_failed')
    // The structured answer streams as text: its time to first chunk is recorded.
    const answering = spans.find(
      (span) => span.name === 'chat model' && span.attributes['lugos.step'] === 2,
    )
    expect(answering?.attributes['gen_ai.response.time_to_first_chunk']).toEqual(expect.any(Number))

    expect(texts(spans)).not.toContain('gen_ai.system_instructions')
    expect(texts(spans)).not.toContain('Internal policy P-7')
    expect(texts(spans)).not.toContain('u-1') // error messages may hold personal data
  })

  it("FR-PD4: given a model reply holding provider data, such as a signed thinking block, kept in the run's history and traced with content 'span', when the run ends, then no span attribute or span event holds the provider data", async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const agent = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          // A provider's opaque data, such as a signed thinking block, kept in the run's history.
          { type: 'provider-data', source: 's/p:m', data: { sig: 'SIG-PROVIDER-DATA-5c1e' } },
          { type: 'text-delta', delta: 'Looking.' },
          { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Done.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [
        {
          name: 'lookup_order',
          description: 'Look up an order.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ ok: true }),
        },
      ],
      budget: { maxSteps: 4 },
    })
    const result = await tracedAgent(agent, {
      tracer: provider.getTracer('support-app'),
      content: 'span',
    }).run('Question').result
    expect(result.stopReason).toBe('end')
    await provider.forceFlush()
    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(4)
    for (const span of spans) {
      expect(JSON.stringify(span.attributes)).not.toContain('SIG-PROVIDER-DATA-5c1e')
      expect(JSON.stringify(span.events)).not.toContain('SIG-PROVIDER-DATA-5c1e')
    }
  })
})
