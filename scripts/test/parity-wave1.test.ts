// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG13 and FR-LANG25 (ADR 0018, section 4): the wave-1 thresholds of a language's parity map
// at the end of its wave-1 closure (T11 for Python, T18 for Rust). check-parity checks the map's shape and counts; this test
// reads the committed map for the thresholds, which check-parity enforces only once the milestone
// is in exit. The counting (`waveThresholds` in scripts/lib/parity.ts) is shared with the wave-2
// test: a usage entry whose gap is ts-only or a divergence leaves the denominator (maintainer, 6 Dec).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type GuardedEntry, waveThresholds } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')

/**
 * Wave-1 rows left pending with the maintainer's decision outstanding, each with its reason. None
 * is left: the core's vector port (search-documents-through-a-vector-port), which T11 left here, is
 * ported in both maps, so its row is read like every other.
 */
const AWAITING: Readonly<Record<string, string>> = {}

/** The wave-1 problems of a parity map, each naming its row; `awaiting` rows are skipped. */
function wave1Problems(
  text: string,
  awaiting: Readonly<Record<string, string>> = AWAITING,
): string[] {
  const guarded: GuardedEntry[] = JSON.parse(
    readFileSync(join(ROOT, 'conformance/guarded.json'), 'utf8'),
  ).entries
  return waveThresholds(text, 1, guarded, awaiting).problems
}

describe('the wave-1 parity of the Python map', () => {
  it('FR-LANG13: given conformance/parity/python.md at the end of T11, when check-parity runs, then no wave-1 row holds a pending gap; every entry of the acceptance/, unit/, conformance/, contracts/ and endpoints/ folders of core, tools, provider-http and the wave-1 testing rows is ported or a divergence, and every guarded entry is ported; at least 90 % of the counted usage/ entries of each wave-1 package are ported, ts-only and divergence gaps left out of the count', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/python.md'), 'utf8')
    expect(wave1Problems(text)).toEqual([])
    expect(Object.keys(AWAITING)).toEqual([])
  })

  it('FR-LANG13: given a planted wave-1 row with a pending gap, a strict entry ts-only, a usage entry that is pending and a usage package under 90 % of its counted entries, when the thresholds are read, then each fails naming its row', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/tools/test/acceptance/a.test.ts` | 0 / 2 | "one": pending T11<br>"two": ts-only: no |',
      '| `packages/tools/test/usage/b.test.ts` | 8 / 10 | "three": pending T11<br>"four": ts-only: Python has no such type |',
      '| `packages/hitl/test/usage/c.test.ts` | 0 / 1 | "five": pending T20 |',
      '',
    ].join('\n')
    expect(wave1Problems(map)).toEqual([
      'packages/tools/test/acceptance/a.test.ts: "one" is pending',
      'packages/tools/test/acceptance/a.test.ts: "one" is neither ported nor a divergence',
      'packages/tools/test/acceptance/a.test.ts: "two" is neither ported nor a divergence',
      'packages/tools/test/usage/b.test.ts: "three" is pending',
      'packages/tools/test/usage/b.test.ts: "three" is a usage entry neither ported, ts-only nor a divergence',
      'tools: 8 of 9 counted usage entries ported',
    ])
  })
})

describe('the wave-1 awaiting list', () => {
  it('FR-LANG13: given a planted Python map whose search-documents-through-a-vector-port row, now ported, regresses to a pending gap, when the thresholds are read with the committed awaiting list, then the row fails, since no wave-1 row is skipped any more', () => {
    const where = 'packages/core/test/usage/search-documents-through-a-vector-port.test.ts'
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      `| \`${where}\` | 1 / 2 | "one": pending T11 |`,
      '',
    ].join('\n')
    expect(wave1Problems(map)).toEqual([
      `${where}: "one" is pending`,
      `${where}: "one" is a usage entry neither ported, ts-only nor a divergence`,
      'core: 1 of 2 counted usage entries ported',
    ])
  })
})

describe('the wave-1 usage count', () => {
  it('FR-LANG13: given a planted wave-1 map whose tools usage holds 17 ported entries, two ts-only gaps and one divergence gap, and whose testing usage holds 8 ported entries, one ts-only gap and one pending gap, when the thresholds are read, then the ts-only and divergence gaps leave the count, so tools passes with 17 of 17 where the old count gave 17 of 20, and testing fails with 8 of 9', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/tools/test/usage/a.test.ts` | 17 / 20 | "one": ts-only: no<br>"two": ts-only: none<br>"three": divergence D-3 |',
      '| `packages/testing/test/usage/b.test.ts` wave 1 | 8 / 10 | "four": ts-only: no<br>"five": pending T11 |',
      '',
    ].join('\n')
    expect(wave1Problems(map, {})).toEqual([
      'packages/testing/test/usage/b.test.ts: "five" is pending',
      'packages/testing/test/usage/b.test.ts: "five" is a usage entry neither ported, ts-only nor a divergence',
      'testing: 8 of 9 counted usage entries ported',
    ])
  })
})

describe('the wave-1 parity of the Rust map', () => {
  it('FR-LANG25: given conformance/parity/rust.md at the end of T18, when check-parity runs, then no wave-1 row holds a pending gap; every entry of the acceptance/, unit/, conformance/, contracts/ and endpoints/ folders of core, tools, provider-http and the wave-1 testing rows is ported or a divergence, and every guarded entry is ported; at least 90 % of the counted usage/ entries of each wave-1 package are ported, ts-only and divergence gaps left out of the count', () => {
    const text = readFileSync(join(ROOT, 'conformance/parity/rust.md'), 'utf8')
    expect(wave1Problems(text, {})).toEqual([])
  })

  it('FR-LANG25: given a planted Rust map whose tools usage entries are 23 of 26 counted ported, three gaps pending and two ts-only, when the thresholds are read, then each fails naming its row', () => {
    const map = [
      '| Reference file | Ported | Gaps |',
      '|---|---|---|',
      '| `packages/tools/test/usage/a.test.ts` | 21 / 24 | "one": pending T18<br>"two": pending T18<br>"three": pending T18 |',
      '| `packages/tools/test/usage/b.test.ts` | 2 / 4 | "four": ts-only: a Rust type refuses it<br>"five": ts-only: no counterpart |',
      '',
    ].join('\n')
    const where = 'packages/tools/test/usage/a.test.ts'
    expect(wave1Problems(map, {})).toEqual([
      ...['one', 'two', 'three'].flatMap((title) => [
        `${where}: "${title}" is pending`,
        `${where}: "${title}" is a usage entry neither ported, ts-only nor a divergence`,
      ]),
      'tools: 23 of 26 counted usage entries ported',
    ])
  })
})
