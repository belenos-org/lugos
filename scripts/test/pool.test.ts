// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The bounded pool that runs py-check's pyright processes at once (lugos-270): the stage's verdict
// and its list of violations must not depend on which process ends first.
import { describe, expect, it } from 'vitest'
import { pooled } from '../lib/pool.ts'

/** A task that resolves `value` after `ms`, counting how many tasks run at once. */
function counting(running: { now: number; most: number }, value: string, ms: number) {
  return async () => {
    running.now += 1
    running.most = Math.max(running.most, running.now)
    await new Promise((resolve) => setTimeout(resolve, ms))
    running.now -= 1
    return value
  }
}

describe('pooled', () => {
  it('returns the results in the order of the tasks, whichever ends first', async () => {
    const running = { now: 0, most: 0 }
    const tasks = [
      counting(running, 'a', 60),
      counting(running, 'b', 5),
      counting(running, 'c', 30),
      counting(running, 'd', 1),
    ]
    expect(await pooled(tasks, 4)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('runs up to the limit at once, never more', async () => {
    const running = { now: 0, most: 0 }
    const tasks = Array.from({ length: 7 }, (_, index) => counting(running, String(index), 20))
    expect(await pooled(tasks, 3)).toEqual(['0', '1', '2', '3', '4', '5', '6'])
    expect(running.most).toBe(3)
  })

  it('runs the tasks one at a time when the limit is below one', async () => {
    const running = { now: 0, most: 0 }
    const tasks = Array.from({ length: 3 }, (_, index) => counting(running, String(index), 5))
    expect(await pooled(tasks, 0)).toEqual(['0', '1', '2'])
    expect(running.most).toBe(1)
  })
})
