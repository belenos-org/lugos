// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A desk's `runs` configuration (ADR 0008, section 3): FR-LS5, in a module scope of its own.
import type { RunStore } from '@lugos/core'
import { describe, expect, it, vi } from 'vitest'

describe('the runs configuration', () => {
  it('FR-LS5: given createApprovals with runs whose leaseMs is 0, −1, 1.5 or NaN, or without ids; a fresh module scope, when the desks are created; @lugos/hitl is imported and memoryRunStore(), createApprovals({ store, clock, runs }) and durableRun() are called, then each invalid desk throws LugosConfigError. The import and calls add no globalThis key, start no timer and call no fetch', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const spies = [
      vi.spyOn(globalThis, 'setTimeout'),
      vi.spyOn(globalThis, 'setInterval'),
      vi.spyOn(globalThis, 'fetch'),
    ]

    const { createApprovals, memoryApprovalStore, memoryRunStore } = await import(
      '../../src/index.ts'
    )
    const { LugosConfigError } = await import('@lugos/core')
    const store = memoryApprovalStore()
    const clock = { now: () => 0 }
    const runStore: RunStore = memoryRunStore()
    const ids = { next: () => 'lease' }
    for (const leaseMs of [0, -1, 1.5, Number.NaN]) {
      expect(
        () => createApprovals({ store, clock, runs: { store: runStore, ids, leaseMs } }),
        `${leaseMs}`,
      ).toThrow(LugosConfigError)
    }
    const withoutIds = () =>
      // @ts-expect-error: `runs` needs `ids`, the lease owners' ids.
      createApprovals({ store, clock, runs: { store: runStore, leaseMs: 1_000 } })
    expect(withoutIds).toThrow(LugosConfigError)
    const desk = createApprovals({ store, clock, runs: { store: runStore, ids, leaseMs: 1_000 } })
    expect(desk.durableRun().journal).toEqual([])

    expect(Reflect.ownKeys(globalThis)).toEqual(keys)
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })
})
