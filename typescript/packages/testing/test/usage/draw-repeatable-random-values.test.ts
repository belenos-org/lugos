// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: draw random values that are the same on every run, with seededRandom, so that a test
// built on random inputs (shuffled tool results, sampled questions) is repeatable.
import { type SeededRandom, seededRandom } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('draw repeatable random values', () => {
  it('given two generators with the same seed, when they draw, then they give the same sequence; another seed gives another one', () => {
    const draw = (seed: number) => {
      const random = seededRandom(seed)
      return [random.next(), random.int(1, 6), random.pick(['a', 'b', 'c'])]
    }
    expect(draw(42)).toEqual(draw(42))
    expect(draw(42)).not.toEqual(draw(43))
    // Small seeds differ too.
    expect(draw(1)).not.toEqual(draw(2))
    expectTypeOf(seededRandom(1)).toEqualTypeOf<SeededRandom>()
  })

  it('given a generator, when it draws many values, then next() stays in [0, 1), int(min, max) reaches both bounds, and pick reaches every element', () => {
    const random = seededRandom(7)
    for (let index = 0; index < 500; index++) {
      const value = random.next()
      expect(value >= 0 && value < 1).toBe(true)
      const int = random.int(-2, 3)
      expect(Number.isInteger(int) && int >= -2 && int <= 3).toBe(true)
    }
    const ints = new Set(Array.from({ length: 200 }, () => random.int(1, 3)))
    expect([...ints].sort()).toEqual([1, 2, 3])
    const picks = new Set(Array.from({ length: 200 }, () => random.pick(['x', 'y', 'z'])))
    expect([...picks].sort()).toEqual(['x', 'y', 'z'])
  })

  it('given an empty array, when pick is called, then it throws', () => {
    expect(() => seededRandom(1).pick([])).toThrow(/empty/)
  })
})
