// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests of two invariants no public seam shows (M10 registry,
// docs/context/usage/elysia.md): the request rebuilt from a pending record keeps its tool call's
// input as JSON text, although the AG-UI interrupt drops it; and ISO 8601 times computed by hand,
// without the ambient clock, equal `toISOString` from year 0 to 9999, where a usage test sees one
// date per run. The answers and the plan of a resume are shown by the usage tests.
import type { ApprovalRecord } from '@lugos/core'
import { seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { isoTime, requestOf } from '../../src/domain/resume.ts'

const record = (fields: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  requestId: 'q1',
  runId: 'run-1',
  assignees: ['editor'],
  createdAt: 0,
  expiresAt: 10,
  status: 'pending',
  version: 0,
  ...fields,
})

describe('requestOf', () => {
  it('rebuilds a tool request with its call and effect, and a middleware request without', () => {
    const tool = record({
      callId: 'call-1',
      toolName: 'publish',
      input: { text: 'draft' },
      effect: 'write',
      requestReason: 'publish needs approval',
    })
    expect(requestOf(tool)).toEqual({
      requestId: 'q1',
      reason: 'publish needs approval',
      call: { callId: 'call-1', name: 'publish', input: '{"text":"draft"}' },
      effect: 'write',
    })
    expect(requestOf(record())).toEqual({ requestId: 'q1', reason: '' })
  })
})

describe('isoTime', () => {
  it('writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999', () => {
    const edges = [
      0,
      -1,
      Date.UTC(2000, 1, 29, 23, 59, 59, 999),
      Date.UTC(1900, 2, 1),
      Date.UTC(2100, 1, 28, 12),
      Date.UTC(2200, 0, 1),
      253_402_300_799_999,
      -62_167_219_200_000,
    ]
    const random = seededRandom(6)
    const drawn = Array.from({ length: 500 }, () =>
      random.int(-62_167_219_200_000, 253_402_300_799_999),
    )
    for (const ms of [...edges, ...drawn]) expect(isoTime(ms)).toBe(new Date(ms).toISOString())
  })
})
