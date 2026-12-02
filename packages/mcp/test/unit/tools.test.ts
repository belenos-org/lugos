// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rules of the package, on inputs the wire never carries but the types allow.
// They also hold the Node coverage threshold of packages/mcp/src: the usage tests run against
// dist/, which that coverage does not count (docs/context/usage/mcp.md).
import { isToolError, LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkNames, effectOf, outputOf, schemaOf } from '../../src/domain/tools.ts'

describe('the pure rules', () => {
  it('keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool', () => {
    const inputSchema = { type: 'object', properties: { tags: { type: 'array', items: [] } } }
    expect(schemaOf({ name: 'tagged', inputSchema })).toBe(inputSchema)
    expect(() => schemaOf({ name: 'odd', inputSchema: { default: undefined } })).toThrow(
      LugosConfigError,
    )
    expect(() => schemaOf({ name: 'odd', inputSchema: 'object' })).toThrow(/odd/)
  })

  it('gives the structured content, else the content, else an empty array', () => {
    expect(
      outputOf({ content: [{ type: 'text', text: 'a' }], structuredContent: { a: 1 } }),
    ).toEqual({ a: 1 })
    expect(outputOf({ content: [{ type: 'text', text: 'a' }] })).toEqual([
      { type: 'text', text: 'a' },
    ])
    expect(outputOf({})).toEqual([])
  })

  it('turns an error result into tool_failed with its text parts, or a fixed message without any', () => {
    const texts = outputOf({
      isError: true,
      content: [
        { type: 'text', text: 'first' },
        { type: 'image' },
        null,
        { type: 'text', text: 'second' },
      ],
    })
    expect(isToolError(texts)).toBe(true)
    expect(texts).toMatchObject({ code: 'tool_failed', message: 'first\nsecond' })
    expect(outputOf({ isError: true, content: [{ type: 'image', data: '' }] })).toMatchObject({
      code: 'tool_failed',
      message: 'the MCP tool reported an error',
    })
  })

  it('refuses names outside the pattern and duplicates', () => {
    expect(() => checkNames(['ok', 'also-ok_2'])).not.toThrow()
    expect(() => checkNames([''])).toThrow(LugosConfigError)
    expect(() => checkNames(['a/b'])).toThrow(/a\/b/)
    expect(() => checkNames(['x'.repeat(65)])).toThrow(LugosConfigError)
    expect(() => checkNames(['x'.repeat(64)])).not.toThrow()
    expect(() => checkNames(['same', 'same'])).toThrow(/same/)
  })

  it('maps a pinned effect whatever the trust, and idempotent only when trusted', () => {
    const info = { name: 't', annotations: { readOnlyHint: true, idempotentHint: true } }
    expect(effectOf(info, false, 'write')).toEqual({ effect: 'write' })
    expect(effectOf(info, true, undefined)).toEqual({ effect: 'read' })
  })
})
