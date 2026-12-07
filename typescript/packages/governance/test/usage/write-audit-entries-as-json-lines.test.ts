// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep an audit trail as JSON lines, one entry per line, with the sink the audit wrappers
// write to.
import type { AuditEntry, AuditOptions, AuditSink } from '@lugos/governance'
import { fixedClock } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('write audit entries as JSON lines', () => {
  it('given a sink that appends JSON lines, when it receives audit entries, then each line parses back to its entry and holds strings, numbers and booleans only', async () => {
    const lines: string[] = []
    // The sink is yours: a file, a log pipeline or a table. It is awaited, and when it throws the
    // audited operation fails with `audit_failed` (fail-closed): wrap it yourself to fail open.
    const sink: AuditSink = async (entry) => {
      lines.push(`${JSON.stringify(entry)}\n`)
    }
    const options: AuditOptions = { sink, clock: fixedClock(1_000), actor: 'ops', tenant: 'A' }

    const entries: AuditEntry[] = [
      {
        type: 'store.deleted',
        at: 1_000,
        actor: 'ops',
        tenant: 'A',
        store: 'run',
        id: 'run-1',
        outcome: 'ok',
      },
      {
        type: 'store.pruned',
        at: 1_000,
        actor: 'ops',
        tenant: 'A',
        store: 'conversation',
        count: 2,
        before: 500,
      },
    ]
    for (const entry of entries) await options.sink(entry)

    expect(lines.map((line) => JSON.parse(line))).toEqual(entries)
    expect(lines.every((line) => line.endsWith('\n') && !line.slice(0, -1).includes('\n'))).toBe(
      true,
    )

    // Content stays out of entries by default: free-text reasons only with `content: 'entry'`.
    expectTypeOf<AuditOptions['content']>().toEqualTypeOf<'none' | 'entry' | undefined>()
    expectTypeOf<AuditEntry['outcome']>().toEqualTypeOf<string | undefined>()
  })
})
