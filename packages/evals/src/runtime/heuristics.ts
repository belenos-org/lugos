// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Heuristic scorers (ADR 0014, section 10): each compares the run's output with the case's
// `expected.output`, and a case without one is not scored.
import type { EmbeddingPort, JsonValue } from '@lugos/core'
import type { ScoreResult } from '../domain/score.ts'
import { equal } from '../domain/trajectory.ts'
import { defineScorer, type Scorer } from './scorers.ts'

const binary = (passed: boolean): ScoreResult => ({ score: passed ? 1 : 0 })

function againstExpected(
  name: string,
  compare: (actual: unknown, expected: JsonValue) => ScoreResult | Promise<ScoreResult>,
): Scorer {
  return defineScorer({
    name,
    score: ({ case: testCase, result }) => {
      const expected = testCase.expected?.output
      if (expected === undefined) {
        return { notScored: `case ${testCase.id} has no expected output`, code: 'not_applicable' }
      }
      return compare(result.output, expected)
    },
  })
}

/** A JSON value as text: a string as is, anything else as its JSON text. */
const text = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value ?? null)

/** The output as JSON data; text is parsed when `parse` is set. `undefined` when it is neither. */
function json(value: unknown, parse = false): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(
      parse && typeof value === 'string' ? value : JSON.stringify(value),
    )
    return parsed
  } catch {
    return undefined
  }
}

function without(value: JsonValue, keys: ReadonlySet<string>): JsonValue {
  if (Array.isArray(value)) return value.map((item) => without(item, keys))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      keys.has(key) ? [] : [[key, without(item, keys)]],
    ),
  )
}

/** 1 when the output equals the expected output as JSON (key order free), else 0. */
export function exactMatch(): Scorer {
  return againstExpected('exactMatch', (actual, expected) => {
    const output = json(actual)
    return binary(output !== undefined && equal(output, expected))
  })
}

/** 1 when the output text contains the expected text, else 0; JSON values compare as JSON text. */
export function includes(): Scorer {
  return againstExpected('includes', (actual, expected) =>
    binary(text(actual).includes(text(expected))),
  )
}

/**
 * 1 when the output, parsed when it is JSON text, equals the expected output once the keys in
 * `ignore` are removed at any depth, else 0.
 */
export function jsonMatch(options: { readonly ignore?: readonly string[] } = {}): Scorer {
  const keys = new Set(options.ignore)
  return againstExpected('jsonMatch', (actual, expected) => {
    const output = json(actual, true)
    return binary(output !== undefined && equal(without(output, keys), without(expected, keys)))
  })
}

/** 1 when the output text matches the expected text read as a regular expression, else 0. */
export function regexMatch(): Scorer {
  return againstExpected('regexMatch', (actual, expected) =>
    binary(new RegExp(text(expected)).test(text(actual))),
  )
}

const norm = (vector: readonly number[]) => Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0))

/**
 * The cosine similarity of the output and expected texts on the caller's embedder, floored at 0.
 * A zero vector has no direction, so it is not scored.
 */
export function embeddingSimilarity(options: { readonly embedder: EmbeddingPort }): Scorer {
  return againstExpected('embeddingSimilarity', async (actual, expected) => {
    const { signal } = new AbortController()
    const values = [text(actual), text(expected)]
    const { embeddings } = await options.embedder.embed({ values, signal })
    const [a = [], b = []] = embeddings
    const lengths = norm(a) * norm(b)
    if (lengths === 0)
      return { notScored: 'a text embeds to a zero vector', code: 'not_applicable' }
    const cosine = a.reduce((sum, x, index) => sum + x * (b[index] ?? 0), 0) / lengths
    return { score: Math.min(1, Math.max(0, cosine)) }
  })
}
