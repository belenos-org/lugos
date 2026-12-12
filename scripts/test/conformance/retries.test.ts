// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The retry fixtures of `conformance/fixtures/retries/` (ADR 0008 §4, amended on 12 December 2026),
// which `lugos-hkn` and `lugos-8d1` share across the languages. The generator's own comparison
// (`generate.ts --check`) keeps them up to date; this test states what each must hold, so that a
// regenerated file cannot record a wrong behaviour.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent, RunRecord } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { RETRY_CASES } from '../../conformance/retries.ts'
import { type RunSetup, resumeRecord } from '../../conformance/runs.ts'

const root = join(import.meta.dirname, '../../..')
const RETRIES = join(root, 'conformance/fixtures/retries')
const EDIT = { post: 'édité', views: 1e21, weight: 0.5 }
const EDIT_TEXT = '{"post":"édité","views":1e+21,"weight":0.5}'
const DRAFT = '{"post":"draft"}'

/** The cases that state the journal the resumed process leaves. */
const LAST = [
  ...['idempotent-form-answered', 'rerun-refuses', 'rerun-throws', 'retry-throws'],
  'tool-now-read',
]

/** What one case gives once resumed: its questions, the inputs that ran and the last result. */
async function resumed(name: string) {
  const read = (file: string) => readFileSync(join(RETRIES, name, file), 'utf8')
  const setup: RunSetup & { source: string; title: string } = JSON.parse(read('resume.json'))
  const record: RunRecord = JSON.parse(read('record.json'))
  const { lines, executions } = await resumeRecord(setup, record)
  expect(`${lines.join('\n')}\n`, name).toBe(read('expected.jsonl'))
  expect(readFileSync(join(root, 'typescript', setup.source), 'utf8')).toContain(setup.title)
  const events: AgentEvent[] = lines.slice(0, -1).map((line) => JSON.parse(line))
  const final: RunRecord = JSON.parse(read('final-record.json'))
  return {
    journal: record.journal,
    ...(LAST.includes(name) && { last: final.journal }),
    questions: events.flatMap((event) =>
      event.type === 'interrupt'
        ? [
            {
              input: event.request.call?.input,
              form: event.request.elicitation !== undefined,
              unknown: event.request.outcomeUnknown !== undefined,
            },
          ]
        : [],
    ),
    inputs: executions.map((execution) => execution.input),
    output: events.flatMap((event) => (event.type === 'tool.result' ? [event.result.output] : [])),
  }
}

describe('the retry fixtures', () => {
  it('given the sixteen retry cases, when the reference resumes each record, then an edited input reaches every question and attempt, a declined form gives tool_outcome_unknown only after a possible earlier effect, a missing tool hides neither a begin nor a saved outcome, a rerun that fails or refuses gives tool_outcome_unknown, and a tool declared otherwise keeps the begin of a retry and a saved content', async () => {
    expect(readdirSync(RETRIES).sort()).toEqual(Object.keys(RETRY_CASES))
    const begun = [{ key: 'w-1:1:0' }]
    expect(await resumed('edited-after-begin')).toEqual({
      journal: begun,
      questions: [{ input: EDIT_TEXT, form: false, unknown: true }],
      inputs: [EDIT],
      output: [{ editedInput: EDIT, output: { url: '/posts/1' } }],
    })
    const form = { input: EDIT_TEXT, form: true, unknown: false }
    expect(await resumed('edited-then-form')).toEqual({
      journal: [],
      questions: [form, form],
      inputs: [EDIT, EDIT],
      output: [{ code: 'denied', message: 'declined' }],
    })
    const unknown = [{ code: 'tool_outcome_unknown', message: 'declined' }]
    expect(await resumed('hook-asks-begun')).toEqual({
      journal: begun,
      questions: [{ input: DRAFT, form: false, unknown: true }],
      inputs: [],
      output: [{ code: 'tool_outcome_unknown', message: 'quota' }],
    })
    expect(await resumed('hook-denies-begun')).toEqual({
      journal: begun,
      questions: [],
      inputs: [],
      output: [{ code: 'tool_outcome_unknown', message: 'quota' }],
    })
    const published = { url: '/posts/1' }
    expect(await resumed('hook-denies-settled')).toEqual({
      journal: [{ key: 'w-1:1:0', outcome: { type: 'returned', value: published } }],
      questions: [],
      inputs: [],
      output: [published],
    })
    const again = [{ key: 'w-1:1:0', attempt: 'w-3' }]
    expect(await resumed('idempotent-form-answered')).toEqual({
      journal: again,
      last: again,
      questions: [{ input: DRAFT, form: true, unknown: true }],
      inputs: [{ post: 'draft' }],
      output: unknown,
    })
    expect(await resumed('idempotent-form-declined')).toEqual({
      journal: begun,
      questions: [{ input: DRAFT, form: true, unknown: true }],
      inputs: [{ post: 'draft' }],
      output: unknown,
    })
    expect(await resumed('retry-form-declined')).toEqual({
      journal: begun,
      questions: [
        { input: DRAFT, form: false, unknown: true },
        { input: DRAFT, form: true, unknown: true },
      ],
      inputs: [{ post: 'draft' }],
      output: unknown,
    })
    const gone = { journal: begun, questions: [], inputs: [] }
    expect(await resumed('tool-gone-approved')).toEqual({
      ...gone,
      output: [{ code: 'tool_outcome_unknown', message: 'LugosError: no tool named publish' }],
    })
    expect(await resumed('tool-gone-begun')).toEqual({
      ...gone,
      output: [{ code: 'tool_outcome_unknown', message: 'Unknown tool: publish' }],
    })
    expect(await resumed('tool-gone-settled')).toEqual({
      ...gone,
      journal: [{ key: 'w-1:1:0', outcome: { type: 'returned', value: published } }],
      output: [published],
    })
    const message = 'Error: key already used'
    const code = 'tool_outcome_unknown'
    const asked = { input: DRAFT, form: false, unknown: true }
    const refused = { code, message: 'the service knows no such draft' }
    expect(await resumed('rerun-refuses')).toEqual({
      journal: begun,
      last: [{ key: 'w-1:1:0', outcome: { type: 'coded', ...refused } }],
      questions: [],
      inputs: [{ post: 'draft' }],
      output: [refused],
    })
    expect(await resumed('rerun-throws')).toEqual({
      journal: begun,
      last: [{ key: 'w-1:1:0', outcome: { type: 'coded', code, message } }],
      questions: [],
      inputs: [{ post: 'draft' }],
      output: [{ code, message }],
    })
    expect(await resumed('retry-throws')).toEqual({
      journal: begun,
      last: [{ key: 'w-1:1:0', attempt: 'r-2', outcome: { type: 'coded', code, message } }],
      questions: [asked],
      inputs: [{ post: 'draft' }],
      output: [{ code, message }],
    })
    expect(await resumed('tool-now-read')).toEqual({
      journal: begun,
      last: [{ key: 'w-1:1:0', attempt: 'r-2', outcome: { type: 'returned', value: published } }],
      questions: [asked],
      inputs: [{ post: 'draft' }],
      output: [published],
    })
    const content = [{ type: 'text', text: 'Page 1' }]
    expect(await resumed('tool-now-end')).toEqual({
      journal: [{ key: 'w-1:1:0', outcome: { type: 'attached', value: 1, content } }],
      questions: [],
      inputs: [{ post: 'final' }],
      output: [1, 'done'],
    })
  })
})
