// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A bounded pool for the checks that start one tool process per package (lugos-270).

/** Runs each task, at most `limit` at once (at least one), and returns their results in the tasks' order. */
export async function pooled<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const index = next
      next += 1
      const task = tasks[index]
      if (task) results[index] = await task()
    }
  }
  const workers = Math.max(1, Math.min(Math.floor(limit), tasks.length))
  await Promise.all(Array.from({ length: workers }, worker))
  return results
}
