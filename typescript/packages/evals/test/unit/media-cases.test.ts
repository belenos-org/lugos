// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED13 (plan.md, M20; ADR 0025 §5), cases: `caseFromRun` keeps a text-only input as its text,
// as before M20, and otherwise the parts of the run's input, URLs included.
import type { ContentPart, RunRecord, SerializedRunState } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { caseFromRun } from '../../src/index.ts'

const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PARTS: readonly ContentPart[] = [
  { type: 'text', text: 'Is this invoice paid?' },
  { type: 'image', mediaType: 'image/png', data: PNG_DATA },
  {
    type: 'file',
    mediaType: 'application/pdf',
    filename: 'report.pdf',
    url: 'https://files.example.test/report.pdf?sig=abc',
  },
]

/** A record of a run ended with `end`, whose user message holds `content`. */
function record(
  content: readonly ContentPart[],
  conversation?: SerializedRunState['conversation'],
): RunRecord {
  return {
    runId: 'run-1',
    status: 'ended',
    version: 2,
    journal: [],
    end: { stopReason: 'end', output: 'Paid on 3 May.' },
    state: {
      version: 1,
      runId: 'run-1',
      agent: 'billing',
      messages: [
        { role: 'system', content: 'Answer from the invoices.' },
        { role: 'user', content },
        { role: 'assistant', content: [{ type: 'text', text: 'Paid on 3 May.' }] },
      ],
      step: 1,
      usage: { inputTokens: 10, outputTokens: 5 },
      pendingToolCalls: [],
      toolResults: [],
      approvals: [],
      ...(conversation && { conversation }),
    },
  }
}

describe('cases from runs with media', () => {
  it('FR-MED13: given records with a text-only input and with an input holding an image and a PDF, in a user message and as a conversation input, when caseFromRun reads them, then the first gives the same string as before M20 and the others their parts', () => {
    const text = caseFromRun({ record: record([{ type: 'text', text: 'Is it paid?' }]) })
    expect(text).toEqual({
      id: 'run-1',
      input: 'Is it paid?',
      expected: { output: 'Paid on 3 May.', trajectory: [] },
    })

    const media = caseFromRun({ record: record(PARTS) })
    expect(media.input).toEqual(PARTS)

    const stored = caseFromRun({
      record: record([{ type: 'text', text: 'earlier' }], { id: 'conv-1', input: PARTS }),
    })
    expect(stored.input).toEqual(PARTS)

    const events = caseFromRun({
      id: 'case-1',
      input: PARTS,
      events: [
        { type: 'run.started', runId: 'run-2', agent: 'billing' },
        { type: 'run.finished', stopReason: 'end', output: 'Paid.' },
      ],
    })
    expect(events.input).toEqual(PARTS)
  })
})
