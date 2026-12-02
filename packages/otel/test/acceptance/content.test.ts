// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT4 (ADR 0010, section 5): message content is off by default; `content: 'span'` records it
// as structured values, never the system instructions, and no status holds an error message.
import { toolError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { CONTENT_KEYS } from '../support/conventions.ts'
import { agentOver, collect, memoryTracing, only, reply, tool } from '../support/tracing.ts'

const CANARY = 'CANARY-7f3a'

/** Runs the canary script, traced with `content`, and returns its exported spans. */
async function canaryRun(content?: 'none' | 'span') {
  const tracing = memoryTracing()
  const agent = agentOver(
    fakeModel([
      reply(
        [],
        [
          { callId: 'call-look', name: 'lookup', input: `{"q":"${CANARY}-arguments"}` },
          { callId: 'call-fail', name: 'fail' },
        ],
      ),
      reply([`The answer is ${CANARY}-output.`]),
    ]),
    {
      instructions: `Be brief. ${CANARY}-instructions`,
      tools: [
        tool('lookup', () => ({ found: `${CANARY}-result` })),
        tool('fail', () => toolError('tool_failed', `${CANARY}-error`)),
      ],
    },
  )
  const traced = tracedAgent(agent, {
    tracer: tracing.tracer,
    ...(content === undefined ? {} : { content }),
  })
  const events = await collect(traced.run(`Question ${CANARY}-input`))
  expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
  return tracing.spans()
}

/** Every text a span exposes: its attributes, its events and its status description. */
function texts(span: ReadableSpan): string[] {
  return [
    JSON.stringify(span.attributes),
    JSON.stringify(span.events.map(({ name, attributes }) => ({ name, attributes }))),
    span.status.message ?? '',
  ]
}

describe('FR-OT4 content off by default', () => {
  it("FR-OT4: given a canary in the run's input, a tool's arguments, its result, another tool's error message and the output, a traced run with default options and the same with content 'span', when they run, then with the default no attribute or span event holds a content key or a value containing the canary, status descriptions included; with 'span', gen_ai.input.messages, gen_ai.output.messages, gen_ai.tool.call.arguments and gen_ai.tool.call.result hold the structured content, gen_ai.system_instructions stays absent and no status description holds the error message's canary", async () => {
    const quiet = await canaryRun()
    expect(quiet.length).toBe(5)
    for (const span of quiet) {
      for (const key of CONTENT_KEYS) expect(span.attributes).not.toHaveProperty(key)
      for (const event of span.events) {
        for (const key of CONTENT_KEYS) expect(event.attributes ?? {}).not.toHaveProperty(key)
      }
      for (const text of texts(span)) expect(text).not.toContain(CANARY)
    }

    const loud = await canaryRun('span')
    expect(loud.length).toBe(5)
    const root = only(loud, 'invoke_agent reader')
    expect(root.attributes['gen_ai.input.messages']).toEqual([
      { role: 'user', parts: [{ type: 'text', content: `Question ${CANARY}-input` }] },
    ])
    expect(root.attributes['gen_ai.output.messages']).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'text', content: `The answer is ${CANARY}-output.` }],
      },
    ])
    const lookup = only(loud, 'execute_tool lookup')
    expect(lookup.attributes['gen_ai.tool.call.arguments']).toEqual({ q: `${CANARY}-arguments` })
    expect(lookup.attributes['gen_ai.tool.call.result']).toEqual({ found: `${CANARY}-result` })
    for (const span of loud) {
      expect(span.attributes).not.toHaveProperty('gen_ai.system_instructions')
      expect(texts(span).join('')).not.toContain(`${CANARY}-instructions`)
      expect(span.status.message ?? '').not.toContain(CANARY)
    }
    expect(only(loud, 'execute_tool fail').attributes['error.type']).toBe('tool_failed')
  })
})
