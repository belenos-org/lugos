// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OR13 (ADR 0012, amendment of 2 Dec): which parts of stored reasoning provider data an Open
// Responses request sends back, with and without `reasoningText`.
import type { ModelRequest } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../../src/mapping/request.ts'
import { responsesBody } from '../../src/mapping/responses-request.ts'

describe('responsesBody and reasoning items', () => {
  it('FR-OR13: given an assistant message holding reasoning provider data with both encrypted_content and raw content, when a model without reasoningText and then one with it build the next request, then the first sends the item without content and the second with it, encrypted_content kept by both', () => {
    const item = {
      type: 'reasoning',
      summary: [],
      encrypted_content: 'enc-1',
      content: [{ type: 'reasoning_text', text: 'Think.' }],
    }
    const request: ModelRequest = {
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Hi?' }] },
        {
          role: 'assistant',
          content: [
            {
              type: 'provider-data',
              source: 'open-responses/p',
              data: { item, text: false, calls: 0 },
            },
            { type: 'text', text: 'Hello.' },
          ],
        },
        { role: 'user', content: [{ type: 'text', text: 'Again?' }] },
      ],
      tools: [],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      signal: new AbortController().signal,
    }
    const reasoningOf = (text: boolean) =>
      (responsesBody('m', request, 'open-responses/p', text).input as JsonObject[]).find(
        (each) => each.type === 'reasoning',
      )
    expect(reasoningOf(false)).toEqual({
      type: 'reasoning',
      summary: [],
      encrypted_content: 'enc-1',
    })
    expect(reasoningOf(true)).toEqual(item)
  })
})
