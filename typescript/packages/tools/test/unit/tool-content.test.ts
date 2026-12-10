// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED9 (plan.md, M20; ADR 0025 §4): `defineTool` recognises tool content and validates its
// `output` only, so a valid output passes with its parts and an invalid one gives `output_invalid`.
import {
  defineAgent,
  type ImagePart,
  type JsonValue,
  type Tool,
  type ToolResult,
  toolContent,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineTool } from '../../src/index.ts'

const pixel: ImagePart = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
}

/** The result the model receives for one call of `tool`. */
async function resultOf(tool: Tool): Promise<ToolResult | undefined> {
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: tool.name, input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])
  const agent = defineAgent({ name: 'shelf', model, tools: [tool], budget: { maxSteps: 3 } })
  for await (const event of agent.run('Go.')) if (event.type === 'tool.result') return event.result
  return undefined
}

const scan = (output: JsonValue) =>
  defineTool({
    name: 'scan',
    description: 'Scans a shelf.',
    input: z.object({}),
    output: z.object({ shelf: z.string().trim() }),
    effect: 'read',
    execute: () => toolContent([{ type: 'text', text: 'Shelf B12.' }, pixel], output),
  })

describe('tool content from defineTool', () => {
  it('FR-MED9: given a defineTool with an output schema whose execute returns tool content, with a valid output and then an invalid one, when the tool runs, then the schema validates the output only: the valid one gives a content result with the validated output and the parts, the invalid one output_invalid', async () => {
    expect(await resultOf(scan({ shelf: '  B12  ' }))).toEqual({
      callId: 'c1',
      name: 'scan',
      kind: 'content',
      output: { shelf: 'B12' },
      content: [{ type: 'text', text: 'Shelf B12.' }, pixel],
    })
    expect(await resultOf(scan({ shelf: 12 }))).toMatchObject({
      kind: 'error',
      output: { code: 'output_invalid' },
    })
  })
})
