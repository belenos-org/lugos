// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-SB1: the CycloneDX 1.6 SBOM of a package, from bun.lock (ADR 0013, section 6).
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'
import { closureOf, parseLock, toCycloneDx } from '../lib/sbom.ts'
import { checkAgainst } from './schema-excerpt.ts'

const excerpt = JSON.parse(
  readFileSync(new URL('./fixtures/cyclonedx-1.6-excerpt.json', import.meta.url), 'utf8'),
)
const groupVersion: string = JSON.parse(
  readFileSync(resolveReference('packages/core/package.json'), 'utf8'),
).version

const purl = (name: string, version: string): string =>
  `pkg:npm/${name.replace(/^@/, '%40')}@${version}`

/**
 * The closure of `@lugos/mcp`, read by hand from bun.lock: its `dependencies`, then theirs. The
 * client's `eventsource-parser` is the nested `@modelcontextprotocol/client/eventsource-parser`
 * entry (3.1.1), not the root 4.1.3; licences are those of each version's own package.json.
 */
const MCP_CLOSURE: ReadonlyArray<readonly [string, string, string]> = [
  ['@lugos/core', groupVersion, 'CECILL-C'],
  ['@lugos/hitl', groupVersion, 'CECILL-C'],
  ['@standard-schema/spec', '1.1.0', 'MIT'],
  ['@modelcontextprotocol/client', '2.4.0', 'Apache-2.0'],
  ['@modelcontextprotocol/core', '2.4.0', 'Apache-2.0'],
  ['zod', '4.6.7', 'MIT'],
  ['cross-spawn', '7.1.2', 'MIT'],
  ['path-key', '3.1.1', 'MIT'],
  ['shebang-command', '2.0.0', 'MIT'],
  ['shebang-regex', '3.0.0', 'MIT'],
  ['which', '2.0.2', 'ISC'],
  ['isexe', '2.0.0', 'ISC'],
  ['eventsource', '3.0.7', 'MIT'],
  ['eventsource-parser', '3.1.1', 'MIT'],
  ['jose', '6.2.19', 'MIT'],
  ['pkce-challenge', '5.0.2', 'MIT'],
]

const runSbom = (name: string) =>
  spawnSync(process.execPath, ['scripts/sbom.ts', name], { encoding: 'utf8' })

type Bom = {
  metadata: { component: { name: string; version: string; purl: string } }
  components: Array<{
    name: string
    version: string
    purl: string
    licenses?: Array<{ license?: { id?: string }; expression?: string }>
  }>
  dependencies: Array<{ ref: string; dependsOn?: string[] }>
}

describe('sbom.ts', () => {
  it('FR-SB1: given bun.lock and the schema excerpt, when sbom.ts runs twice for @lugos/mcp, then both outputs are identical, timestamp-free, valid, and list the closure with licences and its graph', () => {
    const first = runSbom('@lugos/mcp')
    const second = runSbom('@lugos/mcp')
    expect(first.stderr).toBe('')
    expect(first.status).toBe(0)
    expect(second.stdout).toBe(first.stdout)
    expect(first.stdout).not.toMatch(/timestamp|serialNumber/)

    const bom: Bom = JSON.parse(first.stdout)
    expect(checkAgainst(excerpt, bom)).toEqual([])
    expect(bom.metadata.component).toMatchObject({ name: '@lugos/mcp', version: groupVersion })

    const listed = bom.components.map((component) => [
      component.name,
      component.version,
      component.licenses?.[0]?.license?.id ?? component.licenses?.[0]?.expression,
    ])
    expect(listed.sort()).toEqual(MCP_CLOSURE.map((entry) => [...entry]).sort())
    for (const component of bom.components) {
      expect(component.purl).toBe(purl(component.name, component.version))
    }

    const edges = new Map(bom.dependencies.map((entry) => [entry.ref, entry.dependsOn ?? []]))
    expect(edges.size).toBe(MCP_CLOSURE.length + 1)
    expect(edges.get(purl('@lugos/mcp', groupVersion))).toEqual(
      [
        purl('@lugos/core', groupVersion),
        purl('@lugos/hitl', groupVersion),
        purl('@modelcontextprotocol/client', '2.4.0'),
      ].sort(),
    )
    expect(edges.get(purl('cross-spawn', '7.1.2'))).toEqual(
      [purl('path-key', '3.1.1'), purl('shebang-command', '2.0.0'), purl('which', '2.0.2')].sort(),
    )
    expect(edges.get(purl('eventsource', '3.0.7'))).toEqual([purl('eventsource-parser', '3.1.1')])
    expect(edges.get(purl('jose', '6.2.19'))).toEqual([])
  })

  it('the schema checker refuses a component without a type and an unknown bom property', () => {
    const errors = checkAgainst(excerpt, {
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
      components: [{ name: 'x' }],
      extra: true,
    })
    expect(errors).toEqual([
      '#/components/0: missing required property type',
      '#: property extra is not allowed',
    ])
  })

  it('excludes optional peers and keeps required peers in a closure', () => {
    const lock = parseLock(`{
      "lockfileVersion": 1,
      "workspaces": {
        "packages/a": { "name": "@lugos/a", "version": "1.0.0", "dependencies": { "p": "1.0.0" }, "peerDependencies": { "q": "^1" } },
      },
      "packages": {
        "@lugos/a": ["@lugos/a@workspace:packages/a"],
        "p": ["p@1.0.0", "", { "dependencies": { "r": "^2" }, "peerDependencies": { "s": "^1", "t": "^1" }, "optionalPeers": ["s"] }, "sha512-p"],
        "q": ["q@1.2.0", "", {}, "sha512-q"],
        "r": ["r@2.0.0", "", {}, "sha512-r"],
        "p/r": ["r@3.0.0", "", {}, "sha512-r3"],
        "s": ["s@1.0.0", "", {}, "sha512-s"],
        "t": ["t@1.0.0", "", {}, "sha512-t"],
      },
    }`)
    const closure = closureOf(lock, '@lugos/a', (name) => (name === 'r' ? 'ISC' : 'MIT'))
    expect(closure.components.map(({ name, version }) => `${name}@${version}`).sort()).toEqual([
      'p@1.0.0',
      'q@1.2.0',
      'r@3.0.0',
      't@1.0.0',
    ])
    const bom = toCycloneDx(closure)
    expect(checkAgainst(excerpt, bom)).toEqual([])
  })
})
