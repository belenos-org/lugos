// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-6: the licence allow-list and the package-name deny-list (ADR 0001, section 6).
import { describe, expect, it } from 'vitest'
import {
  checkLicences,
  entriesFromBunReport,
  isLicenceAllowed,
  namesFromBunLock,
} from '../lib/licences.ts'

describe('licence expressions', () => {
  it('accepts every licence of the allow-list', () => {
    for (const id of [
      'MIT',
      'Apache-2.0',
      'BSD-2-Clause',
      'BSD-3-Clause',
      'ISC',
      '0BSD',
      'CECILL-B',
      'CECILL-C',
    ]) {
      expect(isLicenceAllowed(id), id).toBe(true)
    }
  })

  it('refuses a licence outside the allow-list', () => {
    expect(isLicenceAllowed('MPL-2.0')).toBe(false)
    expect(isLicenceAllowed('GPL-3.0-only')).toBe(false)
  })

  it('refuses missing, unknown and non-SPDX values', () => {
    for (const value of [
      undefined,
      '',
      'UNLICENSED',
      'SEE LICENSE IN LICENSE.md',
      'UNKNOWN',
      42,
      { type: 'MIT' },
    ]) {
      expect(isLicenceAllowed(value), String(value)).toBe(false)
    }
  })

  it('accepts an OR expression when one side is allowed', () => {
    expect(isLicenceAllowed('MIT OR Apache-2.0')).toBe(true)
    expect(isLicenceAllowed('GPL-3.0-only OR MIT')).toBe(true)
    expect(isLicenceAllowed('(MIT OR GPL-3.0-only) AND Apache-2.0')).toBe(true)
  })

  it('refuses an AND expression when one side is not allowed', () => {
    expect(isLicenceAllowed('MIT AND GPL-3.0-only')).toBe(false)
  })

  it('refuses a licence exception, which needs a human decision', () => {
    expect(isLicenceAllowed('Apache-2.0 WITH LLVM-exception')).toBe(false)
  })

  it('refuses a malformed expression', () => {
    expect(isLicenceAllowed('MIT OR')).toBe(false)
    expect(isLicenceAllowed('(MIT')).toBe(false)
  })
})

describe('checkLicences', () => {
  it('reports nothing for an allowed tree', () => {
    expect(checkLicences([{ name: 'a', license: 'MIT' }], ['a'])).toEqual([])
  })

  it('names the package whose licence is not allowed', () => {
    expect(checkLicences([{ name: 'lightningcss', license: 'MPL-2.0' }], [])).toEqual([
      { name: 'lightningcss', reason: 'licence "MPL-2.0" is not in the allow-list' },
    ])
  })

  it('refuses a denied package name even under an allowed licence', () => {
    const violations = checkLicences(
      [
        { name: '@ai-sdk/gateway', license: 'Apache-2.0' },
        { name: '@vercel/oidc', license: 'Apache-2.0' },
        { name: '@vercelx/fine', license: 'MIT' },
      ],
      [],
    )
    expect(violations.map((v) => v.name)).toEqual(['@ai-sdk/gateway', '@vercel/oidc'])
  })

  it('refuses a denied name found only in the lockfile (another platform)', () => {
    expect(checkLicences([], ['@vercel/cli-exec'])).toEqual([
      { name: '@vercel/cli-exec', reason: 'package name is on the deny-list (bun.lock)' },
    ])
  })
})

describe('inputs', () => {
  it('reads the licence of each package from `bun pm licenses --json`', () => {
    const report = {
      MIT: [{ name: 'a', versions: ['1.0.0'], license: 'MIT' }],
      'MIT OR Apache-2.0': [{ name: 'b', versions: ['2.0.0'], license: 'MIT OR Apache-2.0' }],
    }
    expect(entriesFromBunReport(report)).toEqual([
      { name: 'a', license: 'MIT' },
      { name: 'b', license: 'MIT OR Apache-2.0' },
    ])
  })

  it('lists every resolved package name of bun.lock, trailing commas included', () => {
    const lock = `{
      "lockfileVersion": 2,
      "packages": {
        "@biomejs/biome": ["@biomejs/biome@2.6.9", "", { "optionalDependencies": { "@biomejs/cli-win32-x64": "2.6.9", }, }, "sha512-x"],
        "@biomejs/cli-win32-x64": ["@biomejs/cli-win32-x64@2.6.9", "", { "os": "win32", }, "sha512-y"],
      },
    }`
    expect(namesFromBunLock(lock)).toEqual(['@biomejs/biome', '@biomejs/cli-win32-x64'])
  })
})
