// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-API1 (ADR 0013, section 1): every type named by a declaration an entry point exports is
// itself exported by that entry point, so a caller can name it.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { layoutOf } from '../lib/layout.ts'
import {
  type DeclarationSource,
  entryPointsOf,
  splitSnapshot,
  unreachableTypes,
} from '../lib/reachability.ts'

const file = (path: string, content: string): DeclarationSource => ({ path, content })
const ROOT = join(import.meta.dirname, '..', '..')

describe('unreachableTypes', () => {
  it('FR-API1: given an exported function whose parameter type is module-local, when the check runs, then it names the package, the declaration and the type', () => {
    const files = [
      file('index.d.ts', "export { connect } from './runtime/connect.ts';\n"),
      file(
        'runtime/connect.d.ts',
        'type Options = { readonly url: string };\nexport declare function connect(options: Options): void;\n',
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([
      { package: 'pkg', entry: 'index.d.ts', declaration: 'connect', type: 'Options' },
    ])
  })

  it('FR-API1: given an exported function whose return type its module exports but the entry point does not, when the check runs, then it names the type', () => {
    const files = [
      file('index.d.ts', "export { open } from './desk.ts';\n"),
      file(
        'desk.d.ts',
        'export type Desk = { close(): void };\nexport declare function open(): Desk;\n',
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([
      { package: 'pkg', entry: 'index.d.ts', declaration: 'open', type: 'Desk' },
    ])
  })

  it('FR-API1: a type imported from another internal module and not re-exported is named, under the name its module declares', () => {
    const files = [
      file('index.d.ts', "export type { Event } from './events.ts';\n"),
      file(
        'events.d.ts',
        "import type { Usage as U } from './usage.ts';\nexport type Event = { readonly usage: U };\n",
      ),
      file('usage.d.ts', 'export type Usage = { readonly tokens: number };\n'),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([
      { package: 'pkg', entry: 'index.d.ts', declaration: 'Event', type: 'Usage' },
    ])
  })

  it('accepts types the entry point exports, under any name and through export *', () => {
    const files = [
      file(
        'index.d.ts',
        "export { open } from './desk.ts';\nexport type { Desk as ApprovalDesk } from './desk.ts';\nexport * from './usage.ts';\n",
      ),
      file(
        'desk.d.ts',
        "import type { Usage } from './usage.ts';\nexport type Desk = { readonly usage: Usage };\nexport declare function open(): Desk;\n",
      ),
      file('usage.d.ts', 'export type Usage = { readonly tokens: number };\n'),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([])
  })

  it('ignores other packages, property names, method names and names inside strings or comments', () => {
    const files = [
      file('index.d.ts', "export { run } from './run.ts';\n"),
      file(
        'run.d.ts',
        [
          "import type { Agent } from '@lugos/core';",
          'declare function helper(): void;',
          'type Note = string;',
          '/** Note: see helper. */',
          "export declare function run(agent: Agent, options: { helper: 'Note'; Note?: number; helper(): void }): void;",
          '',
        ].join('\n'),
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([])
  })

  it('ignores the member of a qualified name, even when a module-local type has the same name', () => {
    const files = [
      file('index.d.ts', "export { run } from './run.ts';\n"),
      file(
        'run.d.ts',
        [
          "import type * as wire from '@lugos/wire';",
          'type Options = { local: true };',
          'export declare function run(options: wire.Options): typeof wire.defaults.Options;',
          '',
        ].join('\n'),
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([])
  })

  it('ignores a module-private unique symbol used as a computed key: a brand callers must not forge', () => {
    const files = [
      file('index.d.ts', "export type { Branded } from './brand.ts';\n"),
      file(
        'brand.d.ts',
        'declare const brand: unique symbol;\nexport type Branded = { readonly [brand]: true; readonly [brand]?: true };\n',
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts'])).toEqual([])
  })

  it('checks each entry point on its own', () => {
    const files = [
      file('index.d.ts', "export type { Fetch } from './fetch.ts';\n"),
      file('contracts.d.ts', "export { contract } from './contract.ts';\n"),
      file('fetch.d.ts', 'export type Fetch = () => void;\n'),
      file(
        'contract.d.ts',
        "import type { Fetch } from './fetch.ts';\nexport declare function contract(fetch: Fetch): void;\n",
      ),
    ]
    expect(unreachableTypes('pkg', files, ['index.d.ts', 'contracts.d.ts'])).toEqual([
      { package: 'pkg', entry: 'contracts.d.ts', declaration: 'contract', type: 'Fetch' },
    ])
  })
})

describe('the committed API snapshots', () => {
  it('FR-API1: given the api/ snapshots, when the reachability check runs on each package, then every type named by an exported declaration is exported by its entry point', () => {
    const tree = layoutOf(ROOT).typescript
    const snapshots = readdirSync(join(tree, 'api')).filter((name) => name.endsWith('.d.ts'))
    expect(snapshots.length).toBeGreaterThan(0)
    const findings = snapshots.flatMap((name) => {
      const pkg = name.slice(0, -'.d.ts'.length)
      const manifest = JSON.parse(
        readFileSync(join(tree, 'packages', pkg, 'package.json'), 'utf8'),
      ) as unknown
      const snapshot = readFileSync(join(tree, 'api', name), 'utf8')
      return unreachableTypes(pkg, splitSnapshot(snapshot), entryPointsOf(manifest))
    })
    expect(findings).toEqual([])
  })
})
