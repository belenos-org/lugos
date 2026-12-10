// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG4: every tool call and tool result of the committed wire fixtures holds only the keys its
// reference type declares, read from the frozen `api/core.d.ts` snapshot with the token lexer, so a
// fixture never carries a key that no implementation may write back.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { referenceFile } from '../../lib/layout.ts'
import { type SpannedToken, tokenizeWithSpans } from '../../lib/lexer.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(referenceFile(root, path), 'utf8')
type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type WireFile = { cases: { name: string; json: string }[] }

const isPunctuator = (token: SpannedToken | undefined, value: string) =>
  token?.kind === 'punctuator' && token.value === value

/**
 * The keys of a type alias of the snapshot that is an object type literal or an intersection of
 * object type literals and other such aliases.
 */
function keysOf(tokens: readonly SpannedToken[], name: string): string[] {
  const at = tokens.findIndex(
    (token, index) =>
      token.value === name &&
      tokens[index - 1]?.value === 'type' &&
      isPunctuator(tokens[index + 1], '='),
  )
  if (at === -1) throw new Error(`${name} is not declared in the snapshot`)
  const keys: string[] = []
  let depth = 0
  for (let index = at + 2; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token?.kind === 'punctuator') {
      if (depth === 0 && token.value === ';') break
      if (['{', '(', '[', '<'].includes(token.value)) depth += 1
      else if (['}', ')', ']', '>'].includes(token.value)) depth -= 1
      continue
    }
    if (depth === 0 && token?.kind === 'identifier') {
      keys.push(...keysOf(tokens, token.value))
    } else if (depth === 1 && (token?.kind === 'identifier' || token?.kind === 'string')) {
      const optional = isPunctuator(tokens[index + 1], '?')
      if (isPunctuator(tokens[index + (optional ? 2 : 1)], ':') && token.value !== 'readonly') {
        keys.push(token.value)
      }
    }
  }
  return keys.sort()
}

/** Every object of a JSON value, nested ones included, with its path. */
function* objects(value: Json, path: string): Generator<[string, { [key: string]: Json }]> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* objects(item, `${path}[${index}]`)
  } else if (value !== null && typeof value === 'object') {
    yield [path, value]
    for (const [key, item] of Object.entries(value)) yield* objects(item, `${path}.${key}`)
  }
}

describe('the wire fixtures', () => {
  it('FR-LANG4: given the committed wire fixtures and api/core.d.ts, when each tool call, tool result and their parts are read, then each holds only the keys of its reference type', () => {
    const tokens = tokenizeWithSpans(read('api/core.d.ts'))
    const allowed = {
      ToolCall: keysOf(tokens, 'ToolCall'),
      ToolResult: keysOf(tokens, 'ToolResult'),
      ToolCallPart: keysOf(tokens, 'ToolCallPart'),
      ToolResultPart: keysOf(tokens, 'ToolResultPart'),
    }
    expect(allowed.ToolResult).toEqual(['callId', 'content', 'kind', 'name', 'output'])
    expect(allowed.ToolResultPart).toEqual(['callId', 'content', 'kind', 'name', 'output', 'type'])

    const cases = (file: string) =>
      (JSON.parse(read(`conformance/fixtures/wire/${file}`)) as WireFile).cases.map(
        ({ name, json }) => [`${file}: ${name}`, JSON.parse(json) as Json] as const,
      )
    const extra: string[] = []
    const check = (where: string, value: { [key: string]: Json }, type: keyof typeof allowed) => {
      for (const key of Object.keys(value)) {
        if (!allowed[type].includes(key)) extra.push(`${where}: ${type} has no key ${key}`)
      }
    }
    let checked = 0
    for (const [name, value] of cases('tool-result.json')) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      check(name, value, 'ToolResult')
      checked += 1
    }
    for (const [name, value] of cases('tool-call.json')) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      check(name, value, 'ToolCall')
      checked += 1
    }
    for (const file of ['message.json', 'agent-event.json', 'serialized-run-state.json']) {
      for (const [name, value] of cases(file)) {
        for (const [path, object] of objects(value, name)) {
          if (object.type === 'tool-result') check(path, object, 'ToolResultPart')
          else if (object.type === 'tool-call' && 'callId' in object) {
            check(path, object, 'ToolCallPart')
          } else if (object.type === 'tool.result' && typeof object.result === 'object') {
            check(`${path}.result`, object.result as { [key: string]: Json }, 'ToolResult')
          } else continue
          checked += 1
        }
      }
    }
    expect(checked).toBeGreaterThan(5)
    expect(extra).toEqual([])
  })
})
