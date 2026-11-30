// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Scripted turns and event helpers for running a defined tool through a real agent.
import type { AgentEvent, JsonValue, ModelStreamPart, Tool, ToolResult } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

/** A reply that calls one tool with the given JSON input text. */
export function toolTurn(name: string, input: string, callId = 'call-1'): ModelStreamPart[] {
  return [
    { type: 'tool-call', callId, name, input },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

/** A final text reply. */
export function textTurn(text: string): ModelStreamPart[] {
  return [
    { type: 'text-delta', delta: text },
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 10, outputTokens: 2 },
    },
  ]
}

/** An agent with one tool whose model calls it once with `input`, then answers `Done.`. */
export function agentCalling(tool: Tool, input: string) {
  const model = fakeModel([toolTurn(tool.name, input), textTurn('Done.')])
  const agent = defineAgent({
    name: 'caller',
    model,
    tools: [tool],
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds(),
  })
  return { agent, model }
}

export async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

export const results = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

/** Narrows JSON data to a JSON object. */
export function isRecord(
  value: JsonValue | undefined,
): value is { readonly [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The code of an error tool result's output, if any. */
export function codeOf(result: ToolResult | undefined): unknown {
  const output = result?.output
  return isRecord(output) ? output.code : undefined
}

/** The UTF-8 byte length of a text. */
export const utf8Length = (text: string): number => new TextEncoder().encode(text).length

/** True when the text holds no lone surrogate, so no character was split. */
export const wellFormed = (text: string): boolean =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)
