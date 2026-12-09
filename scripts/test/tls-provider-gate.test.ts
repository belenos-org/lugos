// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// ADR 0022 Q1, as amended on 2026-12-09: rustls takes aws-lc-rs as its provider instead of ring,
// so the crates of the aws-lc-rs tree are approved at any version, like the rest of Q1's tree.
import { describe, expect, it } from 'vitest'
import { APPROVED_CRATES, checkRustLicences } from '../lib/licences-rust.ts'

const AWS_LC_TREE = [
  'aws-lc-rs',
  'aws-lc-sys',
  'cmake',
  'dunce',
  'fs_extra',
  'jobserver',
  'pkg-config',
]

describe('the TLS provider of the ureq transport', () => {
  it('approves the aws-lc-rs tree at any version', () => {
    for (const name of AWS_LC_TREE) expect(APPROVED_CRATES[name]).toBeNull()
  })

  it('accepts the licences aws-lc-sys and dunce declare', () => {
    const packages = [
      {
        name: 'aws-lc-sys',
        version: '0.47.0',
        license:
          'ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)',
        source: 'registry+x',
      },
      {
        name: 'dunce',
        version: '1.0.5',
        license: 'CC0-1.0 OR MIT-0 OR Apache-2.0',
        source: 'registry+x',
      },
    ]
    expect(checkRustLicences(packages)).toEqual([])
  })
})
