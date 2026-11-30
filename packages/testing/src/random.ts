// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A seeded pseudo-random generator (mulberry32) for generated test cases (ADR 0004, section 6).

/** A deterministic sequence of pseudo-random draws. */
export type SeededRandom = {
  /** A float in [0, 1). */
  next(): number
  /** An integer in [min, max]. */
  int(min: number, max: number): number
  /** One element of a non-empty array; throws on an empty one. */
  pick<T>(items: readonly T[]): T
}

/** A generator whose draws depend only on `seed`: the same seed gives the same sequence. */
export function seededRandom(seed: number): SeededRandom {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  return {
    next,
    int,
    pick(items) {
      if (items.length === 0) throw new Error('seededRandom: cannot pick from an empty array')
      const chosen = int(0, items.length - 1)
      return items.reduce((picked, item, index) => (index === chosen ? item : picked))
    },
  }
}
