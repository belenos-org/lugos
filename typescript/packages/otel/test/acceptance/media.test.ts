// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED11 (plan.md, M20; ADR 0025 §7): OpenTelemetry never records media. With content 'span',
// a media part of the run's input is recorded as `{ type: 'blob', modality, mime_type }` without
// its content, tool content as its `output` only, and the caller's `redact` sees text only.
import type { ContentPart } from '@lugos/core'
import { toolContent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { type RedactWhere, type TraceOptions, tracedAgent } from '../../src/index.ts'
import { agentOver, memoryTracing, only, reply, tool } from '../support/tracing.ts'

/** A real 1×1 PNG and the first bytes of a PDF, base64-encoded. */
const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PDF_DATA = 'JVBERi0xLjQK'
const SIGNED = 'https://images.example.test/cat.webp?sig=SIGNED-SECRET'
const INPUT: readonly ContentPart[] = [
  { type: 'text', text: 'Compare ana@example.org with these.' },
  { type: 'image', mediaType: 'image/png', data: PNG_DATA },
  { type: 'image', mediaType: 'image/webp', url: SIGNED },
  { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: PDF_DATA },
]
/** What must never reach a span: the payloads, the URL and its parts. */
const FORBIDDEN = [PNG_DATA, PDF_DATA, SIGNED, 'images.example.test', 'SIGNED-SECRET']

/** Every exported attribute and event of `spans`, as JSON text. */
const exported = (spans: readonly ReadableSpan[]) =>
  JSON.stringify(
    spans.map(({ name, attributes, events }) => ({
      name,
      attributes,
      events: events.map((event) => ({ name: event.name, attributes: event.attributes })),
    })),
  )

async function traced(options: Omit<TraceOptions, 'tracer'>) {
  const tracing = memoryTracing()
  const model = fakeModel([
    reply([], [{ callId: 'c1', name: 'snapshot', input: '{"page":1}' }]),
    reply(['Both match.']),
  ])
  const snapshot = tool('snapshot', () =>
    toolContent([{ type: 'image', mediaType: 'image/png', data: PNG_DATA }], { page: 1 }),
  )
  const agent = tracedAgent(agentOver(model, { tools: [snapshot] }), {
    tracer: tracing.tracer,
    ...options,
  })
  const result = await agent.run(INPUT).result
  expect(result.stopReason).toBe('end')
  const spans = await tracing.spans()
  return {
    spans,
    run: only(spans, 'invoke_agent reader').attributes,
    tool: only(spans, 'execute_tool snapshot').attributes,
  }
}

describe('media in traces', () => {
  it("FR-MED11: given tracedAgent with content 'span' and a redact, inputs with an inline image, a signed image URL and a PDF, and a tool returning tool content, when the run is traced, then gen_ai.input.messages holds each media part as { type: 'blob', modality, mime_type } without content, modality image or document, no exported attribute or event holds a payload or the URL, redact receives text only, and with content 'none' nothing changes", async () => {
    const seen: [string, RedactWhere][] = []
    const redact = (text: string, where: RedactWhere) => {
      seen.push([text, where])
      return text.replaceAll('ana@example.org', '[email]')
    }

    const span = await traced({ content: 'span', redact })

    expect(span.run['gen_ai.input.messages']).toEqual([
      {
        role: 'user',
        parts: [
          { type: 'text', content: 'Compare [email] with these.' },
          { type: 'blob', modality: 'image', mime_type: 'image/png' },
          { type: 'blob', modality: 'image', mime_type: 'image/webp' },
          { type: 'blob', modality: 'document', mime_type: 'application/pdf' },
        ],
      },
    ])
    // Tool content is recorded as its output only.
    expect(span.tool['gen_ai.tool.call.result']).toEqual({ page: 1 })
    const text = exported(span.spans)
    for (const forbidden of FORBIDDEN) expect(text).not.toContain(forbidden)
    expect(seen).toEqual(
      expect.arrayContaining([
        ['Compare ana@example.org with these.', 'user'],
        ['Both match.', 'assistant'],
      ]),
    )
    for (const [given] of seen) {
      for (const forbidden of FORBIDDEN) expect(given).not.toContain(forbidden)
    }

    seen.length = 0
    const none = await traced({ content: 'none', redact })
    expect(seen).toEqual([])
    expect(none.run['gen_ai.input.messages']).toBeUndefined()
    expect(none.tool['gen_ai.tool.call.result']).toBeUndefined()
    const quiet = exported(none.spans)
    for (const forbidden of FORBIDDEN) expect(quiet).not.toContain(forbidden)
  })
})
