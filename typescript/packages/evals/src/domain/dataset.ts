// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Reads a golden set's cases from JSONL text (ADR 0007, section 5). The caller reads the file,
// so a dataset is versioned with the application and this package touches no file system.
import { LugosConfigError } from '@lugos/core'
import type { EvalCase } from './score.ts'

/** A case read from JSONL: an `EvalCase` with whatever other fields its line holds. */
export type JsonCase = EvalCase & { readonly [field: string]: unknown }

function isObject(value: unknown): value is { readonly [field: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A trajectory entry: a string `name`, and either an `input` or a string `raw`, not both. */
function isEntry(value: unknown): boolean {
  if (!isObject(value) || typeof value.name !== 'string') return false
  return 'raw' in value ? typeof value.raw === 'string' && !('input' in value) : 'input' in value
}

/** Whether `expected` is absent, or an object whose `trajectory`, if present, lists entries. */
function isExpected(expected: unknown): boolean {
  if (expected === undefined) return true
  if (!isObject(expected)) return false
  const { trajectory } = expected
  return trajectory === undefined || (Array.isArray(trajectory) && trajectory.every(isEntry))
}

function parseLine(line: string, number: number): unknown {
  try {
    return JSON.parse(line)
  } catch {
    throw new LugosConfigError(`line ${number}: not JSON`)
  }
}

/**
 * Reads one JSON object per line, in file order; blank lines are skipped. A line that is not a
 * JSON object, has no string `id`, has a non-boolean `shouldAbstain`, an `expected` that is not
 * `{ output?, trajectory? }` or repeats an `id` throws `LugosConfigError` naming its line
 * (counted from 1).
 */
export function readCases(text: string): readonly JsonCase[] {
  const cases: JsonCase[] = []
  const seen = new Map<string, number>()
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue
    const number = index + 1
    const value = parseLine(line, number)
    if (!isObject(value)) throw new LugosConfigError(`line ${number}: not a JSON object`)
    const { id, shouldAbstain, expected } = value
    if (typeof id !== 'string') throw new LugosConfigError(`line ${number}: no string id`)
    if (shouldAbstain !== undefined && typeof shouldAbstain !== 'boolean') {
      throw new LugosConfigError(`line ${number}: shouldAbstain is not a boolean`)
    }
    if (!isExpected(expected)) {
      throw new LugosConfigError(`line ${number}: expected is not { output?, trajectory? }`)
    }
    const first = seen.get(id)
    if (first !== undefined) {
      throw new LugosConfigError(`line ${number}: id ${id} already on line ${first}`)
    }
    seen.set(id, number)
    cases.push(shouldAbstain === undefined ? { ...value, id } : { ...value, id, shouldAbstain })
  }
  return cases
}

/**
 * Writes `cases` as JSONL, one case per line, which `readCases` reads back deep-equal. The caller
 * writes the text where it wants: this package touches no file system.
 */
export function formatCases(cases: readonly EvalCase[]): string {
  return cases.map((testCase) => `${JSON.stringify(testCase)}\n`).join('')
}
