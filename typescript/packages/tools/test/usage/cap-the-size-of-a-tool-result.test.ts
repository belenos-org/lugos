// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: cap the size of a tool result, so one tool call never floods the model's context. A
// result whose JSON text exceeds maxResultBytes (in UTF-8 bytes) becomes a TruncatedResult.
// The guide truncates an exported catalogue:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#failure-cases
import type { JsonValue, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { TruncatedResult } from '@lugos/tools'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const bytes = (text: string) => new TextEncoder().encode(text).length

/** Runs `tool` once through an agent and returns the output the model received. */
async function outputOf(tool: Tool): Promise<JsonValue | undefined> {
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: tool.name, input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [{ type: 'finish', finishReason: { unified: 'stop' } }],
  ])
  const agent = defineAgent({ name: 'exporter', model, tools: [tool], budget: { maxSteps: 3 } })
  for await (const event of agent.run('Export.')) {
    if (event.type === 'tool.result') return event.result.output
  }
  return undefined
}

/** A tool that returns `value`, capped at `maxResultBytes`. */
const returning = (value: unknown, maxResultBytes: number) =>
  defineTool({
    name: 'export_catalogue',
    description: 'Export the catalogue.',
    input: z.object({}),
    effect: 'read',
    maxResultBytes,
    execute: () => value,
  })

/** How an application recognises a truncated result. */
function isTruncated(value: unknown): value is TruncatedResult {
  return (
    typeof value === 'object' && value !== null && 'truncated' in value && value.truncated === true
  )
}

describe('cap the size of a tool result', () => {
  it('given a tool with maxResultBytes, when its result fits, is exactly the cap, or is nothing, then the model receives it unchanged', async () => {
    const small = ['book 0', 'book 1']
    expect(await outputOf(returning(small, 64))).toEqual(small)

    const exact = 'x'.repeat(62) // its JSON text, with the two quotes, is exactly 64 bytes
    expect(bytes(JSON.stringify(exact))).toBe(64)
    expect(await outputOf(returning(exact, 64))).toBe(exact)

    expect(await outputOf(returning(undefined, 64))).toBeNull() // a tool that returns nothing
  })

  it('given a result whose text is short in characters but over the cap in UTF-8 bytes, when it is returned, then it is truncated, with originalBytes counted in bytes', async () => {
    const masks = '🎭'.repeat(20) // 40 UTF-16 units, 80 UTF-8 bytes
    const output = await outputOf(returning(masks, 64))

    expect(isTruncated(output)).toBe(true)
    expect(output).toMatchObject({ truncated: true, originalBytes: bytes(JSON.stringify(masks)) })
  })

  it('FR-TL4: given a result larger than maxResultBytes, with multi-byte and escape-heavy text, when it is returned, then the model receives { truncated, originalBytes, preview }: valid JSON within the cap once serialized, whose preview is the longest prefix of the JSON text that fits and never splits a character', async () => {
    const texts = [
      'é🎭字'.repeat(200),
      '"\\\n\t\u0001'.repeat(200),
      'a🎭"\\'.repeat(150),
      '🎭'.repeat(300),
    ]
    const splitCharacter = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    for (const text of texts) {
      // A sweep of caps, so that some cut lands inside a surrogate pair and inside an escape.
      for (let maxResultBytes = 64; maxResultBytes < 140; maxResultBytes += 1) {
        const output = await outputOf(returning({ text }, maxResultBytes))
        const json = JSON.stringify({ text })
        if (!isTruncated(output)) throw new Error(`not truncated at ${maxResultBytes}`)

        expect(Object.keys(output)).toEqual(['truncated', 'originalBytes', 'preview'])
        expect(output.originalBytes).toBe(bytes(json))
        expect(bytes(JSON.stringify(output))).toBeLessThanOrEqual(maxResultBytes)
        expect(json.startsWith(output.preview)).toBe(true)
        expect(splitCharacter.test(output.preview)).toBe(false)
        const next = json.slice(output.preview.length).codePointAt(0) ?? 0
        const longer = { ...output, preview: output.preview + String.fromCodePoint(next) }
        expect(bytes(JSON.stringify(longer))).toBeGreaterThan(maxResultBytes)
      }
    }
  })
})
