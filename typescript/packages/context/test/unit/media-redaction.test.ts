// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED12 (plan.md, M20; ADR 0025 §7), redaction: the caller's function reaches every text of a
// user message and of tool content, and a media part, which it cannot scrub, passes unchanged.
import type { ImagePart, Message } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type RedactWhere, redactMessages } from '../../src/index.ts'

const MARK = 'K-7731'
const pixel: ImagePart = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
}

describe('redaction of media messages', () => {
  it('FR-MED12: given messages with text and media parts, a user message with an inline image and a PDF by URL and a tool message with tool content holding a text part and an image, when redactMessages runs, then each text is redacted, the tool content text as a tool result, and each media part equals the input', () => {
    const pdf = {
      type: 'file',
      mediaType: 'application/pdf',
      filename: `${MARK}.pdf`,
      url: `https://files.example.test/${MARK}.pdf`,
    } as const
    const messages: Message[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: `Read ${MARK}.` }, pixel, pdf],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            callId: 'c1',
            name: 'scan',
            kind: 'content',
            output: { order: MARK },
            content: [{ type: 'text', text: `Scan of ${MARK}.` }, pixel],
          },
        ],
      },
    ]
    const where: [string, RedactWhere][] = []
    const redact = (text: string, at: RedactWhere) => {
      where.push([text, at])
      return text.replaceAll(MARK, '[id]')
    }

    expect(redactMessages(messages, redact)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Read [id].' }, pixel, pdf] },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            callId: 'c1',
            name: 'scan',
            kind: 'content',
            output: { order: '[id]' },
            content: [{ type: 'text', text: 'Scan of [id].' }, pixel],
          },
        ],
      },
    ])
    expect(where).toEqual([
      [`Read ${MARK}.`, 'user'],
      [MARK, 'tool.result'],
      [`Scan of ${MARK}.`, 'tool.result'],
    ])
  })
})
