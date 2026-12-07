// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rules of @lugos/mcp: which names a listed tool may take (ADR 0010, section 2), which
// effect its annotations give it (section 3), and what its result gives the model.
import {
  type Effect,
  type JsonSchema,
  type JsonValue,
  LugosConfigError,
  type Tool,
  type ToolError,
  toolError,
} from '@lugos/core'

/** What the server declares about one of its tools: the caller's options decide on it. */
export type McpToolInfo = {
  /** The tool's name on the server, without the prefix. */
  readonly name: string
  readonly title?: string
  readonly description?: string
  /** The server's hints, empty when it declares none: untrusted unless the caller trusts it. */
  readonly annotations: {
    readonly title?: string | undefined
    readonly readOnlyHint?: boolean | undefined
    readonly destructiveHint?: boolean | undefined
    readonly idempotentHint?: boolean | undefined
    readonly openWorldHint?: boolean | undefined
  }
}

/** The names a model can call, as MCP's own rule and the providers' agree. */
const NAME = /^[a-zA-Z0-9_-]{1,64}$/

/** Refuses a name outside `NAME` or shared by two tools: lugos never rewrites a name. */
export function checkNames(names: readonly string[]): void {
  const seen = new Set<string>()
  for (const name of names) {
    if (!NAME.test(name)) {
      throw new LugosConfigError(
        `MCP tool "${name}" does not match ${NAME.source}: drop it with include, or change the prefix`,
      )
    }
    if (seen.has(name)) throw new LugosConfigError(`MCP tool "${name}" is listed twice`)
    seen.add(name)
  }
}

/** A JSON object, such as the arguments of a tool call. */
export const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isJson = (value: unknown): value is JsonValue =>
  value === null ||
  ['boolean', 'number', 'string'].includes(typeof value) ||
  (Array.isArray(value) ? value.every(isJson) : isJsonSchema(value))

/** A JSON object, such as a JSON Schema document or a form's answer. */
export const isJsonSchema = (value: unknown): value is JsonSchema =>
  isObject(value) && Object.values(value).every(isJson)

/** The listed tool's `inputSchema`, verbatim; anything parsed from the wire is JSON. */
export function schemaOf(tool: {
  readonly name: string
  readonly inputSchema: unknown
}): JsonSchema {
  if (isJsonSchema(tool.inputSchema)) return tool.inputSchema
  throw new LugosConfigError(`MCP tool "${tool.name}" has an inputSchema that is not JSON`)
}

/**
 * ADR 0010, section 3: only a trusted server's hints relax a safeguard; untrusted or absent
 * hints give `external` and no `idempotent`. `pinned`, the caller's `effects` entry, wins.
 */
export function effectOf(
  info: McpToolInfo,
  trusted: boolean,
  pinned: Effect | undefined,
): Pick<Tool, 'effect' | 'idempotent'> {
  const { readOnlyHint, openWorldHint, idempotentHint } = info.annotations
  const declared = readOnlyHint === true ? 'read' : openWorldHint === false ? 'write' : 'external'
  const effect = pinned ?? (trusted ? declared : 'external')
  const idempotent = trusted && readOnlyHint !== true && idempotentHint === true
  return idempotent ? { effect, idempotent } : { effect }
}

/** The part of a `tools/call` result that reaches the model. */
export type CallOutcome = {
  readonly content?: readonly unknown[] | undefined
  readonly structuredContent?: unknown
  readonly isError?: boolean | undefined
}

const textOf = (block: unknown): string[] =>
  typeof block === 'object' && block !== null && 'text' in block && typeof block.text === 'string'
    ? [block.text]
    : []

/** The structured content, else the content array; a tool error carries the server's text. */
export function outputOf(result: CallOutcome): unknown {
  const content = result.content ?? []
  if (result.isError !== true) return result.structuredContent ?? content
  const text = content.flatMap(textOf).join('\n')
  return failed(text === '' ? 'the MCP tool reported an error' : text)
}

/** A failed tool call, as a value for the model (ADR 0010, section 2). */
export const failed = (message: string): ToolError => toolError('tool_failed', message)
