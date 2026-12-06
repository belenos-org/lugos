// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-API2: one fixed version group (ADR 0013, section 2); NFR-6: what pack.ts generates is
// git-ignored and outside Biome.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'

const packageNames = (): string[] =>
  readdirSync(resolveReference('packages/'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(
      (entry) =>
        JSON.parse(readFileSync(resolveReference(`packages/${entry.name}/package.json`), 'utf8'))
          .name,
    )
    .sort()

describe('the release configuration', () => {
  it('FR-API2: given the changesets configuration, when it is read, then fixed holds one group with the 16 package names, and only them', () => {
    const config = JSON.parse(readFileSync('.changeset/config.json', 'utf8'))
    expect(packageNames()).toHaveLength(16)
    expect(config.fixed).toHaveLength(1)
    expect([...config.fixed[0]].sort()).toEqual(packageNames())
  })

  it('ignores the archives, the scratch install and the SBOMs in git and in Biome (NFR-6)', () => {
    const ignored = readFileSync('.gitignore', 'utf8').split('\n')
    for (const pattern of [
      '.pack/',
      'node_modules/',
      resolveReference('packages/*/sbom.cdx.json'),
    ]) {
      expect(ignored, pattern).toContain(pattern)
    }
    const includes: string[] = JSON.parse(readFileSync('biome.json', 'utf8')).files.includes
    for (const pattern of ['!.pack', '!node_modules', '!**/sbom.cdx.json']) {
      expect(includes, pattern).toContain(pattern)
    }
  })
})
