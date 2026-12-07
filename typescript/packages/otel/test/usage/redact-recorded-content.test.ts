// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: record message content in spans for debugging while keeping secrets out of the tracing
// backend, with your own redaction function.
// Guide: docs/guides/otel.md, "The steps", step 6.
import { defineAgent } from '@lugos/core'
import { type Redact, type RedactWhere, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

describe('redact recorded content', () => {
  it("given tracedAgent with content 'span' and a redact that hides card numbers, when a run whose input, tool arguments, tool result and answer hold a card number is traced, then no span holds it, each content attribute holds the replacement, and redact learns where each text comes from", async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const seen: RedactWhere[] = []
    // Your detector: lugos ships none. Here, sixteen digits.
    const redact: Redact = (text, where) => {
      seen.push(where)
      return text.replaceAll(/\b\d{16}\b/g, '[card]')
    }
    const agent = defineAgent({
      name: 'billing',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"card":"4111111111111111"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Refunded to 4111111111111111.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [
        {
          name: 'refund',
          description: 'Refunds a card.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ card: '4111111111111111', amount: 20 }),
        },
      ],
      budget: { maxSteps: 2 },
    })
    const traced = tracedAgent(agent, {
      tracer: provider.getTracer('billing-app'),
      content: 'span',
      redact,
    })

    await traced.run('Refund 4111111111111111, please.').result
    await provider.forceFlush()
    const spans = exporter.getFinishedSpans()

    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('4111111111111111')
    const tool = spans.find((span) => span.name === 'execute_tool refund')?.attributes
    expect(tool?.['gen_ai.tool.call.arguments']).toEqual({ card: '[card]' })
    expect(tool?.['gen_ai.tool.call.result']).toEqual({ card: '[card]', amount: 20 })
    expect([...new Set(seen)]).toEqual(['user', 'tool.arguments', 'tool.result', 'assistant'])
  })
})
