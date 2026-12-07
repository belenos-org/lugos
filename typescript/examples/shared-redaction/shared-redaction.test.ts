// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX18 (plan.md, M13; ADR 0016, section 9): one caller function redacts what model calls send
// (`redaction` in @lugos/context) and what spans record (`redact` in @lugos/otel), so a secret
// reaches neither the model provider nor the tracing backend, and both hold the same texts.
import { type Redact as RequestRedact, redaction } from '@lugos/context'
import { defineAgent, type Message } from '@lugos/core'
import { type TraceOptions, type Redact as TraceRedact, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, expectTypeOf, it } from 'vitest'

const SECRET = 'tok_5f3a9c'

/** The caller's one function: it replaces the secret and ignores where the text comes from. */
const hideSecret = (text: string) => text.replaceAll(SECRET, '[secret]')

describe('one redaction for model requests and spans', () => {
  it("FR-CTX18: given one caller function passed to redaction and to tracedAgent's redact, when a traced run with content 'span' whose input, tool arguments, tool result and string output hold the secret runs, then no request the model receives and no span attribute holds the secret, the redacted input, tool arguments and tool result are equal in both, the output attribute holds the redacted output, and the one function fits both option types", async () => {
    const model = fakeModel([
      [
        {
          type: 'tool-call',
          callId: 'c1',
          name: 'check_token',
          input: JSON.stringify({ token: SECRET }),
        },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: `Token ${SECRET} is valid.` },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const agent = defineAgent({
      name: 'support',
      model,
      tools: [
        {
          name: 'check_token',
          description: 'Checks an access token.',
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ token: SECRET, valid: true }),
        },
      ],
      middleware: [redaction(hideSecret)],
      budget: { maxSteps: 2 },
    })
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const traced = tracedAgent(agent, {
      tracer: provider.getTracer('support-app'),
      content: 'span',
      redact: hideSecret,
    })

    const result = await traced.run(`Is ${SECRET} still valid?`).result
    await provider.forceFlush()
    const spans = exporter.getFinishedSpans()

    // The run itself keeps the raw output: only what leaves toward the model and the traces is redacted.
    expect(result.output).toBe(`Token ${SECRET} is valid.`)
    expect(JSON.stringify(model.requests.map((request) => request.messages))).not.toContain(SECRET)
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain(SECRET)

    const sent: readonly Message[] = model.requests[1]?.messages ?? []
    const run = spans.find((span) => span.name === 'invoke_agent support')?.attributes ?? {}
    const tool = spans.find((span) => span.name === 'execute_tool check_token')?.attributes ?? {}
    const userText = sent[0]?.role === 'user' ? sent[0].content[0]?.text : undefined
    const call = sent[1]?.role === 'assistant' ? sent[1].content[0] : undefined
    const answer = sent[2]?.role === 'tool' ? sent[2].content[0] : undefined
    expect(run['gen_ai.input.messages']).toEqual([
      { role: 'user', parts: [{ type: 'text', content: userText }] },
    ])
    expect(call?.type === 'tool-call' && JSON.parse(call.input)).toEqual(
      tool['gen_ai.tool.call.arguments'],
    )
    expect(answer?.output).toEqual(tool['gen_ai.tool.call.result'])
    expect(run['gen_ai.output.messages']).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Token [secret] is valid.' }] },
    ])

    // One function fits both options: the two packages declare the same structural type.
    const forRequests: RequestRedact = hideSecret
    const forTraces: NonNullable<TraceOptions['redact']> = hideSecret
    expectTypeOf(forRequests).toEqualTypeOf<TraceRedact>()
    expectTypeOf(forTraces).toEqualTypeOf<RequestRedact>()
  })
})
