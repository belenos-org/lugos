// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What the media fixtures of the port wave share (ADR 0026 §3 to §6, M21 T2): the tiny payloads
// the reference's M20 tests use, and the scripted runs every media fixture describes as data. A
// run is the wave-3 vocabulary (`wave3/runs.ts`) with two additions: its `input` may be a list of
// parts, and a stub tool's call may return tool content (`{ content, output }`). The scripted
// model's id and turns, the clock and the id prefix make every run exact.
import { createHash } from 'node:crypto'
import {
  type Agent,
  type Budget,
  type ContentPart,
  defineAgent,
  type Effect,
  type FilePart,
  type ImagePart,
  type JsonValue,
  type Middleware,
  type ModelPort,
  type ModelStreamPart,
  type RunInput,
  type Tool,
  type ToolChoice,
  type ToolErrorCode,
  toolContent,
  toolError,
} from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { scripted } from '../events.ts'

/** A real 1×1 PNG, the same bytes as the core tests' image (`core/test/support/media.ts`). */
export const PNG = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
} as const satisfies ImagePart

/** The one-page PDF of `provider-http/test/acceptance/media.test.ts`, with its filename. */
export const PDF = {
  type: 'file',
  mediaType: 'application/pdf',
  filename: 'report.pdf',
  data: 'JVBERi0xLjAKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqIDIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iaiAzIDAgb2JqPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCAzIDNdL1BhcmVudCAyIDAgUj4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSPj4KJSVFT0YK',
} as const satisfies FilePart

export const text = (value: string): ContentPart => ({ type: 'text', text: value })

/** The lowercase hex SHA-256 of a text's UTF-8. */
export const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

/** Pretty JSON, as `fixtures.ts` writes its files. */
export const jsonFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** One call's outcome: a value, tool content, or an error result. */
export type MediaCall =
  | { readonly value: JsonValue }
  | { readonly content: readonly ContentPart[]; readonly output: JsonValue }
  | { readonly error: { readonly code: ToolErrorCode; readonly message: string } }

/** A stub tool: each call id gives its outcome; some need approval. */
export type MediaTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: { readonly [key: string]: JsonValue }
  readonly effect: Effect
  readonly needsApproval?: true
  readonly calls: { readonly [callId: string]: MediaCall }
}

/** One scripted run, as data. */
export type MediaRun = {
  readonly agent: {
    readonly name: string
    readonly instructions?: string
    readonly budget: Budget
    readonly toolChoice?: ToolChoice
    readonly tools: readonly MediaTool[]
    readonly clock: { readonly start: number; readonly step: number }
  }
  readonly model: { readonly id: string; readonly turns: readonly (readonly ModelStreamPart[])[] }
  readonly ids: { readonly prefix: string }
  readonly input: RunInput
}

/** The stub tools of a run. */
export function toolsOf(tools: readonly MediaTool[]): Tool[] {
  return tools.map(
    ({ calls, needsApproval, ...definition }): Tool => ({
      ...definition,
      ...(needsApproval && { needsApproval }),
      execute(_input, ctx) {
        const call = calls[ctx.callId]
        if (call === undefined) throw new Error(`no outcome for call ${ctx.callId}`)
        if ('value' in call) return call.value
        if ('content' in call) return toolContent(call.content, call.output)
        return toolError(call.error.code, call.error.message)
      },
    }),
  )
}

/** The agent of `run` on `model` (its scripted port unless given), with `middleware`. */
export function agentOf(
  run: MediaRun,
  middleware: readonly Middleware[] = [],
  model: ModelPort = scripted(run.model.id, run.model.turns),
): Agent<unknown, unknown> {
  const { tools, clock, ...rest } = run.agent
  return defineAgent({
    ...rest,
    model,
    tools: toolsOf(tools),
    middleware,
    clock: fixedClock(clock.start, clock.step),
    ids: sequentialIds(run.ids.prefix),
  })
}

/** A text reply, then `finish` with usage. */
export function textReply(value: string, inputTokens = 10, outputTokens = 5): ModelStreamPart[] {
  return [
    { type: 'text-delta', delta: value },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens, outputTokens } },
  ]
}

/** A reply that calls one tool, then `finish` with usage. */
export function toolReply(
  callId: string,
  name: string,
  input: JsonValue,
  inputTokens = 10,
  outputTokens = 5,
): ModelStreamPart[] {
  return [
    { type: 'tool-call', callId, name, input: JSON.stringify(input) },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens, outputTokens },
    },
  ]
}

/** A `read` tool with an object schema and the given calls. */
export const stubTool = (
  name: string,
  calls: MediaTool['calls'],
  effect: Effect = 'read',
): MediaTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  calls,
})
