// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-9tm.11 (decisions, 11 Dec, "Maintainer: decisions on the review follow-ups"): a Python
// distribution or a Rust crate is published when it is ready (a workspace member, which py-pack or
// rs-pack builds and tests), declares the conformance pin, and its parity map covers its
// TypeScript counterpart with no pending entry and no divergence that is closed or missing; a
// package whose lugos dependency is held is held too. docs/releasing.md states the list, its
// counts and the commands that build and publish exactly that list.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentWave5 } from '../lib/parity.ts'
import {
  type Member,
  readReleaseSet,
  releaseBlockProblems,
  releaseBlocks,
  releaseSet,
  withReleaseBlocks,
} from '../lib/release-set.ts'

const ROOT = join(import.meta.dirname, '../..')
const PIN = 'e05aa52f'
const URL = (pin: string) => `https://github.com/belenos-org/lugos/tree/${pin}/conformance`

const pyproject = (name: string, deps: string[] = [], pin = PIN): Member => ({
  directory: name,
  manifest: `[project]\nname = "lugos-${name}"\nversion = "0.2.0.dev0"\ndependencies = [${deps
    .map((dep) => `"lugos-${dep}>=0.2.0,<0.3"`)
    .join(', ')}]\n\n[project.urls]\nConformance = "${URL(pin)}"\n`,
})
const crate = (name: string, deps: string[] = [], dev: string[] = []): Member => ({
  directory: name,
  manifest: `[package]\nname = "lugos-${name}"\nversion.workspace = true\n\n[dependencies]\n${deps
    .map((dep) => `lugos-${dep} = { path = "../${dep}", version = "0.2.0-dev" }`)
    .join('\n')}\n\n[dev-dependencies]\n${dev
    .map((dep) => `lugos-${dep} = { path = "../${dep}", version = "0.2.0-dev" }`)
    .join('\n')}\n\n[package.metadata.lugos]\nreference = "${PIN}"\n`,
})

const MAP = [
  '| Reference file | Ported | Gaps |',
  '|---|---|---|',
  '| `packages/core/test/a.test.ts` | 2 / 3 | "x": ts-only: a TypeScript type |',
  '| `packages/core/test/b.test.ts` | 1 / 2 | "y": divergence D-1 |',
  '| `packages/tools/test/a.test.ts` | 1 / 1 | — |',
  '| `packages/mcp/test/a.test.ts` | 0 / 1 | "z": pending T7 |',
  '| `packages/ag-ui/test/a.test.ts` | 1 / 1 | — |',
  '| `packages/elysia/test/a.test.ts` | 0 / 1 | "w": pending T9 |',
  '| `packages/a2a/test/a.test.ts` | 0 / 1 | "v": divergence D-2 |',
  '| `packages/rag/test/a.test.ts` | 1 / 1 | — |',
  '| `packages/hitl/test/a.test.ts` | 1 / 1 | — |',
  '| `packages/a2ui` | 0 / 4 | "*": out-of-scope |',
].join('\n')
const DIVERGENCES = [
  '| ID | Difference | Reason | Decision |',
  '|---|---|---|---|',
  '| D-1 | Python: a difference in force. | why | Agent |',
  '| D-2 | **Closed in M18** (T5a). Was: a difference. | why | Agent |',
].join('\n')

describe('the release set of a language', () => {
  it('publishes a ready package whose map covers its counterpart, and holds the others with their reasons', () => {
    const set = releaseSet({
      language: 'python',
      pin: PIN,
      parityMap: MAP,
      divergences: DIVERGENCES,
      members: [
        pyproject('core'),
        pyproject('tools', ['core']),
        pyproject('mcp', ['core']),
        pyproject('ag-ui', ['core']),
        pyproject('a2a', ['core']),
        pyproject('rag', ['core'], 'a912c290'),
        pyproject('hitl', ['core', 'mcp']),
        pyproject('evals', ['core']),
      ],
    })
    expect(set.members).toBe(8)
    expect(set.publish).toEqual(['lugos-core', 'lugos-tools'])
    expect(set.held).toEqual([
      { name: 'lugos-mcp', reasons: ['packages/mcp/test/a.test.ts: "z" is pending T7'] },
      { name: 'lugos-ag-ui', reasons: ['packages/elysia/test/a.test.ts: "w" is pending T9'] },
      {
        name: 'lugos-a2a',
        reasons: ['packages/a2a/test/a.test.ts: "v" cites D-2, which is closed'],
      },
      { name: 'lugos-rag', reasons: [`declares the pin a912c290, not ${PIN}`] },
      { name: 'lugos-hitl', reasons: ['depends on lugos-mcp, which is held'] },
      { name: 'lugos-evals', reasons: ['the parity map has no row of packages/evals'] },
    ])
  })

  it('orders the published packages so that each comes after the lugos packages it depends on', () => {
    const set = releaseSet({
      language: 'python',
      pin: PIN,
      parityMap: MAP,
      divergences: DIVERGENCES,
      members: [pyproject('tools', ['core']), pyproject('core')],
    })
    expect(set.publish).toEqual(['lugos-core', 'lugos-tools'])
  })

  it('holds a crate whose counterpart is out of scope, one citing a missing divergence, and one whose dev-dependency is held', () => {
    const map = `${MAP}\n| \`packages/otel/test/a.test.ts\` | 0 / 1 | "u": divergence D-9 |`
    const set = releaseSet({
      language: 'rust',
      pin: PIN,
      parityMap: map,
      divergences: DIVERGENCES,
      members: [
        crate('core'),
        crate('a2ui', ['core']),
        crate('otel', ['core']),
        crate('tools', ['core'], ['otel']),
      ],
    })
    expect(set.publish).toEqual(['lugos-core'])
    expect(set.held).toEqual([
      { name: 'lugos-a2ui', reasons: ['the parity map keeps packages/a2ui out of scope'] },
      {
        name: 'lugos-otel',
        reasons: ['packages/otel/test/a.test.ts: "u" cites D-9, which is not a divergence row'],
      },
      { name: 'lugos-tools', reasons: ['depends on lugos-otel, which is held'] },
    ])
  })

  it('writes commands that build and publish exactly the set, never the whole workspace', () => {
    const python = releaseSet({
      language: 'python',
      pin: PIN,
      parityMap: MAP,
      divergences: DIVERGENCES,
      members: [pyproject('core'), pyproject('tools', ['core']), pyproject('mcp', ['core'])],
    })
    const rust = releaseSet({
      language: 'rust',
      pin: PIN,
      parityMap: MAP,
      divergences: DIVERGENCES,
      members: [crate('core'), crate('mcp', ['core'])],
    })
    const blocks = releaseBlocks({ python, rust })
    const text = [...blocks.values()].join('\n')
    expect(blocks.get('python-list')).toContain('2 of the 3 Python distributions')
    expect(blocks.get('python-list')).toContain('`lugos-mcp`')
    expect(blocks.get('rust-list')).toContain('1 of the 2 crates')
    expect(blocks.get('python-build')).toContain('for name in lugos-core lugos-tools; do')
    expect(blocks.get('python-build')).toContain('uv build --package "$name"')
    expect(blocks.get('python-publish')).toContain(
      'uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_core-*\n',
    )
    expect(blocks.get('python-publish')).toContain('.cache/pypi-dist/lugos_tools-*\n')
    expect(blocks.get('python-publish')).not.toContain('lugos_mcp')
    expect(blocks.get('rust-dry-run')).toContain('cargo publish --workspace --exclude lugos-mcp')
    expect(blocks.get('rust-publish')).toContain('cargo publish --workspace --exclude lugos-mcp')
    expect(text).not.toContain('--all-packages')
    expect(text).not.toContain('pypi-dist/*\n')
  })

  it('names a stale or missing block of the document, and rewrites it', () => {
    const blocks = new Map([['python-list', 'Two distributions.']])
    const stale =
      'a\n<!-- release-set:python-list -->\nOld.\n<!-- /release-set:python-list -->\nb\n'
    expect(releaseBlockProblems('r.md', stale, blocks)).toEqual([
      'r.md: the block release-set:python-list is not what `bun scripts/release-set.ts --write` writes',
    ])
    expect(releaseBlockProblems('r.md', 'a\n', blocks)).toEqual([
      'r.md: no block release-set:python-list',
    ])
    const fresh = withReleaseBlocks(stale, blocks)
    expect(fresh).toBe(
      'a\n<!-- release-set:python-list -->\nTwo distributions.\n<!-- /release-set:python-list -->\nb\n',
    )
    expect(releaseBlockProblems('r.md', fresh, blocks)).toEqual([])
  })
})

describe('the release set of the tree', () => {
  it('reads every workspace member of each language', async () => {
    const python = await readReleaseSet(ROOT, 'python')
    const rust = await readReleaseSet(ROOT, 'rust')
    // With each wave-5 member whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
    const members = {
      python: 15 + presentWave5(ROOT, 'python').length,
      rust: 13 + presentWave5(ROOT, 'rust').length,
    }
    expect(python.members).toBe(members.python)
    expect(rust.members).toBe(members.rust)
    expect(python.publish.length + python.held.length).toBe(members.python)
    expect(rust.publish.length + rust.held.length).toBe(members.rust)
    expect(python.publish[0]).toBe('lugos-core')
    expect(rust.publish[0]).toBe('lugos-core')
  })

  it('docs/releasing.md states the set, its counts and its commands as the tree derives them', async () => {
    const blocks = releaseBlocks({
      python: await readReleaseSet(ROOT, 'python'),
      rust: await readReleaseSet(ROOT, 'rust'),
    })
    const path = 'docs/releasing.md'
    expect(releaseBlockProblems(path, readFileSync(join(ROOT, path), 'utf8'), blocks)).toEqual([])
    expect(blocks.size).toBe(6)
  })
})
