// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX16 (plan.md, M13; ADR 0016, section 9): redaction applies from the first model call of a
// run, so the request the model receives first already has its untrusted texts redacted.
import { defineAgent, type ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { redaction } from '../../src/index.ts'

const MARK = 'K-7731'

describe('redaction', () => {
  it('given redaction(redact) with a redact that replaces a marker, and a run whose instructions and user input hold the marker, when the run ends, then the request sent on model call 1 keeps the system message unchanged and holds the user text with the marker replaced', async () => {
    const redact = (text: string) => text.replaceAll(MARK, '[id]')
    const first: ModelStreamPart[] = [
      { type: 'provider-data', source: 'test', data: { note: MARK } },
      { type: 'text-delta', delta: `Looking up ${MARK}.` },
      {
        type: 'tool-call',
        callId: 'c1',
        name: 'lookup',
        input: JSON.stringify({ [MARK]: { id: MARK, count: 2, open: true } }),
      },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ]
    const last: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]
    const model = fakeModel([first, last])
    const agent = defineAgent({
      name: 'support',
      instructions: `Never repeat ${MARK}.`,
      model,
      tools: [
        {
          name: 'lookup',
          description: `Looks up an order such as ${MARK}.`,
          inputSchema: { type: 'object' },
          effect: 'read',
          execute: () => ({ order: MARK, items: [MARK, 3] }),
        },
      ],
      middleware: [redaction(redact)],
      budget: { maxSteps: 2 },
    })

    const result = await agent.run(`Where is order ${MARK}?`).result
    expect(result.stopReason).toBe('end')

    expect(model.requests[0]?.messages).toEqual([
      { role: 'system', content: `Never repeat ${MARK}.` },
      { role: 'user', content: [{ type: 'text', text: 'Where is order [id]?' }] },
    ])
  })
})
