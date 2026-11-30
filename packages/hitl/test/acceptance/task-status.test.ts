// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Run status and task statuses (ADR 0008, section 7): FR-TS1 to FR-TS3, against the vendored
// MCP Tasks and A2A 1.0.1 enums quoted with their sources.
import type { RunEnd, RunRecord, SerializedRunState } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { a2aTaskState, mcpTaskStatus, type RunStatus, runStatus } from '../../src/index.ts'
import {
  a2aStates,
  a2aTaskStateSource,
  mcpTaskStatusSources,
  mcpValues,
} from '../fixtures/task-states.ts'
import { interruptedRun } from '../support/runs.ts'

/** Every run status, `finished` with each stop reason but `interrupted`. */
const statuses: readonly RunStatus[] = [
  { kind: 'running' },
  { kind: 'stranded' },
  { kind: 'interrupted' },
  { kind: 'finished', stopReason: 'end', output: 'Done.' },
  { kind: 'finished', stopReason: 'max_steps' },
  { kind: 'finished', stopReason: 'budget' },
  { kind: 'finished', stopReason: 'denied' },
  { kind: 'finished', stopReason: 'aborted' },
  {
    kind: 'failed',
    error: { name: 'LugosError', message: 'The model failed.', code: 'model_failed' },
  },
]

const label = (status: RunStatus): string =>
  status.kind === 'finished' ? `finished: ${status.stopReason}` : status.kind

/** ADR 0008, section 7: values that lugos's mapping never produces, on purpose. */
const mcpUnused = ['failed']
const a2aUnused = ['TASK_STATE_UNSPECIFIED', 'TASK_STATE_SUBMITTED', 'TASK_STATE_AUTH_REQUIRED']

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort()

describe('task statuses', () => {
  it('FR-TS1: given every run status and a fixture of the MCP TaskStatus values as each source writes them, when mcpTaskStatus maps each, then the two sources give the same set, the values are those of ADR 0008 section 7 and in that set, terminal statuses map to completed or cancelled, interrupted to input_required, running and stranded to working, and failed is never produced and listed as deliberately unused', () => {
    const [spec, schema] = mcpTaskStatusSources
    const source = sorted(mcpValues(spec.quote))
    expect(source).toHaveLength(5)
    expect(sorted(mcpValues(schema.quote))).toEqual(source)

    const mapped = Object.fromEntries(
      statuses.map((status) => [label(status), mcpTaskStatus(status)]),
    )
    expect(mapped).toEqual({
      running: 'working',
      stranded: 'working',
      interrupted: 'input_required',
      'finished: end': 'completed',
      'finished: max_steps': 'completed',
      'finished: budget': 'completed',
      'finished: denied': 'completed',
      'finished: aborted': 'cancelled',
      failed: 'completed',
    })
    const produced = sorted(Object.values(mapped))
    for (const value of produced) expect(source).toContain(value)
    expect(produced).not.toContain('failed')
    expect(sorted([...produced, ...mcpUnused])).toEqual(source)
    expect(produced.filter((value) => mcpUnused.includes(value))).toEqual([])
  })

  it('FR-TS2: given the same statuses and a fixture of A2A TaskState names with its source, its terminal set and its interrupted set, when a2aTaskState maps each, then the values are those of ADR 0008 section 7, each is in the fixture, terminal statuses map into the terminal set and interrupted to TASK_STATE_INPUT_REQUIRED, TASK_STATE_REJECTED only for denied, and UNSPECIFIED, SUBMITTED and AUTH_REQUIRED are never produced and listed as deliberately unused', () => {
    expect(a2aTaskStateSource).toMatchObject({ revision: 'v1.0.1 (3303592)', lines: '187-208' })
    const { names, terminal, interrupted } = a2aStates(a2aTaskStateSource.quote)
    expect(names).toHaveLength(9)
    expect(terminal).toEqual([
      'TASK_STATE_COMPLETED',
      'TASK_STATE_FAILED',
      'TASK_STATE_CANCELED',
      'TASK_STATE_REJECTED',
    ])
    expect(interrupted).toEqual(['TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_AUTH_REQUIRED'])

    const mapped = Object.fromEntries(
      statuses.map((status) => [label(status), a2aTaskState(status)]),
    )
    expect(mapped).toEqual({
      running: 'TASK_STATE_WORKING',
      stranded: 'TASK_STATE_WORKING',
      interrupted: 'TASK_STATE_INPUT_REQUIRED',
      'finished: end': 'TASK_STATE_COMPLETED',
      'finished: max_steps': 'TASK_STATE_FAILED',
      'finished: budget': 'TASK_STATE_FAILED',
      'finished: denied': 'TASK_STATE_REJECTED',
      'finished: aborted': 'TASK_STATE_CANCELED',
      failed: 'TASK_STATE_FAILED',
    })
    for (const value of Object.values(mapped)) expect(names).toContain(value)
    for (const status of statuses) {
      if (status.kind === 'finished' || status.kind === 'failed')
        expect(terminal).toContain(a2aTaskState(status))
    }
    expect(Object.entries(mapped).filter(([, value]) => value === 'TASK_STATE_REJECTED')).toEqual([
      ['finished: denied', 'TASK_STATE_REJECTED'],
    ])
    const produced = sorted(Object.values(mapped))
    for (const value of a2aUnused) expect(produced).not.toContain(value)
    expect(sorted([...produced, ...a2aUnused])).toEqual(sorted(names))
  })
})

describe('runStatus', () => {
  it('FR-TS3: given run records running with a lease expiring at T read at T − 1 and at T, running without a lease, interrupted, ended with each stop reason and an output, and ended with an error, when runStatus reads each, then running, then stranded at T, stranded, interrupted, finished with the stop reason and output, and failed with the error', async () => {
    const { first } = await interruptedRun(['publish'])
    const state: SerializedRunState = first.state
    const record = (fields: Pick<RunRecord, 'status'> & Partial<RunRecord>): RunRecord => ({
      runId: state.runId,
      state,
      version: 1,
      journal: [],
      ...fields,
    })
    const T = 10_000
    const leased = record({ status: 'running', lease: { owner: 'id-9', expiresAt: T } })
    expect(runStatus(leased, T - 1)).toEqual({ kind: 'running' })
    expect(runStatus(leased, T)).toEqual({ kind: 'stranded' })
    expect(runStatus(record({ status: 'running' }), T)).toEqual({ kind: 'stranded' })
    expect(runStatus(record({ status: 'interrupted' }), T)).toEqual({ kind: 'interrupted' })

    for (const stopReason of ['end', 'max_steps', 'budget', 'denied', 'aborted'] as const) {
      const end: RunEnd = { stopReason, output: { answer: stopReason } }
      expect(runStatus(record({ status: 'ended', end }), T)).toEqual({
        kind: 'finished',
        stopReason,
        output: { answer: stopReason },
      })
    }
    const error = { name: 'LugosError', message: 'The model failed.', code: 'model_failed' }
    expect(runStatus(record({ status: 'ended', end: { error } }), T)).toEqual({
      kind: 'failed',
      error,
    })
  })
})
