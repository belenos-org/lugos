// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// runStatus on records the core never writes but a store could hold, on the sources: kept for
// the Node coverage thresholds of packages/hitl/src; test/usage/report-a-run-as-a-task.test.ts
// documents the same cases on the built package.
import type { RunRecord } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { runStatus } from '../../src/index.ts'
import { interruptedRun } from '../support/runs.ts'

describe('runStatus edge records', () => {
  it('reads an end without output, an interrupted end and an ended record without its end', async () => {
    const { first } = await interruptedRun(['publish'])
    const ended = (end?: RunRecord['end']): RunRecord => ({
      runId: first.state.runId,
      state: first.state,
      status: 'ended',
      version: 1,
      journal: [],
      ...(end === undefined ? {} : { end }),
    })
    expect(runStatus(ended({ stopReason: 'budget' }), 0)).toEqual({
      kind: 'finished',
      stopReason: 'budget',
    })
    expect(runStatus(ended({ stopReason: 'interrupted' }), 0)).toEqual({ kind: 'interrupted' })
    expect(runStatus(ended(), 0)).toEqual({
      kind: 'failed',
      error: { name: 'Error', message: 'The run record ended without its end.' },
    })
  })
})
