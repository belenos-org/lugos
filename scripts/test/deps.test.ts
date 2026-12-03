// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-8: packages depend only on the edges allowed in dependency-graph.json (ADR 0001, section 7).
// FR-A1, FR-A2, FR-A5: layers, purity and agent rules inside packages (ADR 0003, section 1).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkGraph,
  type Graph,
  type GraphViolation,
  parseGraph,
  scanWorkspace,
  type WorkspacePackage,
} from '../lib/deps.ts'

const graph: Graph = {
  packages: {
    '@lugos/core': { lugos: [], external: ['@standard-schema/spec'] },
    '@lugos/tools': { lugos: ['@lugos/core'], external: ['zod'], test: ['@lugos/testing'] },
    '@lugos/testing': { lugos: ['@lugos/core'], external: [] },
  },
}

const core = (overrides: Partial<WorkspacePackage> = {}): WorkspacePackage => ({
  name: '@lugos/core',
  manifest: { exports: { '.': './src/index.ts' } },
  files: [],
  ...overrides,
})
const tools = (overrides: Partial<WorkspacePackage> = {}): WorkspacePackage => ({
  name: '@lugos/tools',
  manifest: { dependencies: { '@lugos/core': 'workspace:*' } },
  files: [],
  ...overrides,
})
const testing = (): WorkspacePackage => ({
  name: '@lugos/testing',
  manifest: { exports: { '.': './src/index.ts', './contracts': './src/contracts.ts' } },
  files: [],
})

describe('checkGraph', () => {
  it('accepts allowed edges and imports', () => {
    const files = [{ path: 'src/index.ts', content: "import { packageName } from '@lugos/core'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([])
  })

  it('refuses a package missing from the graph (a new package needs an ADR)', () => {
    expect(checkGraph(graph, [core(), { name: '@lugos/rag', manifest: {}, files: [] }])).toEqual([
      {
        package: '@lugos/rag',
        reason: 'not listed in dependency-graph.json (a new package needs an ADR)',
      },
    ])
  })

  it('refuses a workspace edge that is not allowed', () => {
    const manifest = { dependencies: { '@lugos/tools': 'workspace:*' } }
    expect(checkGraph(graph, [core({ manifest }), tools()])).toEqual([
      { package: '@lugos/core', reason: 'dependency on @lugos/tools is not an allowed edge' },
    ])
  })

  it('refuses a runtime dependency of core, in any dependency field', () => {
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const manifest = { [field]: { 'left-pad': '1.3.0' } }
      expect(checkGraph(graph, [core({ manifest })]), field).toEqual([
        { package: '@lugos/core', reason: 'dependency on left-pad is not an allowed edge' },
      ])
    }
  })

  it('refuses an import of a package that is not an allowed edge', () => {
    const files = [{ path: 'src/index.ts', content: "export * from '@lugos/tools'" }]
    expect(checkGraph(graph, [core({ files }), tools()])).toEqual([
      {
        package: '@lugos/core',
        reason: 'src/index.ts:1 imports @lugos/tools, which is not an allowed edge (rule: edges)',
      },
    ])
  })

  it('refuses a deep import that the target does not export', () => {
    const files = [{ path: 'src/a.ts', content: "import { x } from '@lugos/core/src/internal.ts'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason:
          'src/a.ts:1 imports @lugos/core/src/internal.ts, which @lugos/core does not export (rule: entry points)',
      },
    ])
  })

  it('accepts a subpath that the target exports', () => {
    const manifest = { exports: { '.': './src/index.ts', './testing': './src/testing.ts' } }
    const files = [
      { path: 'test/a.test.ts', content: "const m = await import('@lugos/core/testing')" },
    ]
    expect(checkGraph(graph, [core({ manifest }), tools({ files })])).toEqual([])
  })

  it('refuses a relative import that leaves its package', () => {
    const files = [{ path: 'src/a.ts', content: "import { x } from '../../core/src/index.ts'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason: 'src/a.ts:1 imports ../../core/src/index.ts, outside its package (rule: edges)',
      },
    ])
  })

  it('accepts a relative import inside its package', () => {
    const files = [{ path: 'test/a.test.ts', content: "import { x } from '../src/index.ts'" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })

  it('ignores import-like text in comments (M0 review finding)', () => {
    const files = [{ path: 'src/index.ts', content: "// import x from '@lugos/tools'\n" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })
})

describe('third-party imports in src', () => {
  it('refuses an import of a package that is not an allowed edge', () => {
    const files = [{ path: 'src/index.ts', content: "export * from 'zod'" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([
      {
        package: '@lugos/core',
        reason: 'src/index.ts:1 imports zod, which is not an allowed edge (rule: edges)',
      },
    ])
  })

  it('refuses an allowed package that the manifest does not declare', () => {
    const files = [{ path: 'src/schema.ts', content: "import { z } from 'zod/v4'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason: 'src/schema.ts:1 imports zod/v4, which package.json does not declare (rule: edges)',
      },
    ])
  })

  it('accepts an allowed package declared as a peer', () => {
    const manifest = {
      dependencies: { '@lugos/core': 'workspace:*' },
      peerDependencies: { zod: '4.0.0' },
    }
    const files = [{ path: 'src/schema.ts', content: "import { z } from 'zod'" }]
    expect(checkGraph(graph, [core(), tools({ manifest, files })])).toEqual([])
  })

  it('leaves tests free to import the workspace dev tools and node modules', () => {
    const files = [
      {
        path: 'test/a.test.ts',
        content: "import { it } from 'vitest'\nimport { join } from 'node:path'",
      },
    ]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })
})

describe('test-only edges', () => {
  it('accepts a test-only edge from a test file, by name and entry points', () => {
    const files = [
      {
        path: 'test/unit/a.test.ts',
        content: "import { a } from '@lugos/testing'\nimport { b } from '@lugos/testing/contracts'",
      },
    ]
    expect(checkGraph(graph, [core(), testing(), tools({ files })])).toEqual([])
  })

  it('refuses a test-only edge from src', () => {
    const files = [{ path: 'src/index.ts', content: "import { a } from '@lugos/testing'" }]
    expect(checkGraph(graph, [core(), testing(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason:
          'src/index.ts:1 imports @lugos/testing, an edge allowed only in test files (rule: test-only edges)',
      },
    ])
  })

  it('refuses a test-only edge to a path the target does not export', () => {
    const files = [{ path: 'test/a.test.ts', content: "import '@lugos/testing/src/fake.ts'" }]
    expect(checkGraph(graph, [core(), testing(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason:
          'test/a.test.ts:1 imports @lugos/testing/src/fake.ts, which @lugos/testing does not export (rule: entry points)',
      },
    ])
  })

  it('refuses from a test file a package listed in no edge', () => {
    const files = [{ path: 'test/a.test.ts', content: "import '@lugos/rag'" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([
      {
        package: '@lugos/core',
        reason: 'test/a.test.ts:1 imports @lugos/rag, which is not an allowed edge (rule: edges)',
      },
    ])
  })
})

const layered: Graph = {
  packages: {
    '@lugos/core': {
      lugos: [],
      external: [],
      layers: ['domain', 'ports', 'runtime'],
      pure: ['domain'],
      ambient: ['runtime/clock.ts'],
    },
  },
}
const distExports = {
  '.': { types: './dist/index.d.ts', default: './dist/index.js' },
  './testing': './dist/testing.js',
}
const layeredCore = (files: WorkspacePackage['files']): WorkspacePackage => ({
  name: '@lugos/core',
  manifest: { exports: distExports },
  files,
})
const reasons = (violations: readonly GraphViolation[]) => violations.map((v) => v.reason)

describe('layers', () => {
  it('accepts inward imports, entry points importing any layer, and dist exports', () => {
    const files = [
      { path: 'src/index.ts', content: "export * from './runtime/run.ts'" },
      { path: 'src/testing.ts', content: "export * from './domain/state.ts'" },
      { path: 'src/runtime/run.ts', content: "import '../ports/model.ts'\nimport './loop.ts'" },
      { path: 'src/ports/model.ts', content: "import type { S } from '../domain/state.ts'" },
      { path: 'src/domain/state.ts', content: "import './sub/part.ts'" },
      { path: 'src/domain/sub/part.ts', content: 'export const part = 1' },
    ]
    expect(checkGraph(layered, [layeredCore(files)])).toEqual([])
  })

  it('refuses a layer importing an entry point', () => {
    const files = [{ path: 'src/domain/state.ts', content: "import '../index.ts'" }]
    expect(reasons(checkGraph(layered, [layeredCore(files)]))).toEqual([
      'src/domain/state.ts:1 imports ../index.ts, but layer domain may import only domain (rule: layers)',
    ])
  })

  it('refuses a source file in a folder that is not a layer', () => {
    const files = [{ path: 'src/misc/a.ts', content: '' }]
    expect(reasons(checkGraph(layered, [layeredCore(files)]))).toEqual([
      'src/misc/a.ts is in no layer folder (domain, ports, runtime) (rule: layers)',
    ])
  })

  it('skips the layer rules for a package without layers', () => {
    const files = [{ path: 'src/extra.ts', content: 'export const x = 1' }]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })
})

describe('purity and ambient rules', () => {
  it('accepts the Clock implementation and Math members other than random', () => {
    const files = [
      { path: 'src/runtime/clock.ts', content: 'export const now = () => Date.now()' },
      { path: 'src/runtime/run.ts', content: 'const n = Math.floor(2)\nconst f = x.Date' },
    ]
    expect(reasons(checkGraph(layered, [layeredCore(files)]))).toEqual([
      'src/runtime/run.ts:2 uses Date in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)',
    ])
  })

  it('reads Math?.random as Math.random', () => {
    const files = [{ path: 'src/domain/r.ts', content: 'const r = Math?.random()' }]
    expect(reasons(checkGraph(layered, [layeredCore(files)]))).toEqual([
      'src/domain/r.ts:1 uses Math.random, forbidden in the pure layer domain (rule: purity)',
    ])
  })
})

describe('test doubles', () => {
  it('accepts reading globalThis.fetch and comparing it', () => {
    const files = [
      {
        path: 'test/a.test.ts',
        content: 'const f = globalThis.fetch\nif (globalThis.fetch === f) {}',
      },
    ]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })

  it('refuses vi.stubGlobal of fetch with either quote and in examples', () => {
    const files = [{ path: 'test/a.test.ts', content: 'vi.stubGlobal("fetch", f)' }]
    const examples = [{ path: 'examples/chat/run.test.ts', content: "vi.stubGlobal('fetch', f)" }]
    expect(checkGraph(graph, [core({ files })], examples)).toEqual([
      {
        package: '@lugos/core',
        reason:
          'test/a.test.ts:1 uses vi.stubGlobal(fetch); test doubles exist only for lugos ports (rule: test doubles)',
      },
      {
        package: 'examples',
        reason:
          'examples/chat/run.test.ts:1 uses vi.stubGlobal(fetch); test doubles exist only for lugos ports (rule: test doubles)',
      },
    ])
  })
})

describe('oracle imports', () => {
  const ORACLE_REASON =
    'imports @a2ui/agent, an oracle that patches globals on import, outside a *.oracle.test.ts file (rule: oracles)'

  it('accepts @a2ui/agent and its subpaths in *.oracle.test.ts files, in packages and examples', () => {
    const files = [
      { path: 'test/acceptance/catalog.oracle.test.ts', content: "import '@a2ui/agent'" },
      {
        path: 'test/unit/surface.oracle.test.ts',
        content: "const agent = await import('@a2ui/agent/catalog')",
      },
    ]
    const examples = [
      { path: 'examples/ui/surface.oracle.test.ts', content: "import { x } from '@a2ui/agent'" },
    ]
    expect(checkGraph(graph, [core(), tools({ files })], examples)).toEqual([])
  })

  it('refuses @a2ui/agent and its subpaths in any other file, in packages and examples', () => {
    const files = [
      { path: 'test/unit/surface.test.ts', content: "import { x } from '@a2ui/agent'" },
      { path: 'test/unit/oracle.ts', content: "export * from '@a2ui/agent/catalog'" },
      { path: 'test/unit/helper.oracle.ts', content: "const a = await import('@a2ui/agent')" },
    ]
    const examples = [{ path: 'examples/ui/run.test.ts', content: "import '@a2ui/agent'" }]
    expect(checkGraph(graph, [core(), tools({ files })], examples)).toEqual([
      { package: '@lugos/tools', reason: `test/unit/surface.test.ts:1 ${ORACLE_REASON}` },
      {
        package: '@lugos/tools',
        reason: `test/unit/oracle.ts:1 ${ORACLE_REASON.replace('@a2ui/agent', '@a2ui/agent/catalog')}`,
      },
      { package: '@lugos/tools', reason: `test/unit/helper.oracle.ts:1 ${ORACLE_REASON}` },
      { package: 'examples', reason: `examples/ui/run.test.ts:1 ${ORACLE_REASON}` },
    ])
  })

  it('does not mistake another @a2ui package or a lookalike name for the oracle', () => {
    const files = [
      { path: 'test/unit/a.test.ts', content: "import '@a2ui/agents'\nimport '@a2ui/lit'" },
    ]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([])
  })
})

describe('parseGraph', () => {
  it('reads the repository graph', () => {
    const text = readFileSync(new URL('../../dependency-graph.json', import.meta.url), 'utf8')
    expect(parseGraph(JSON.parse(text)).packages['@lugos/core']?.layers).toEqual([
      'domain',
      'ports',
      'runtime',
    ])
  })

  it('refuses a malformed graph', () => {
    expect(() => parseGraph({ packages: { '@lugos/core': { lugos: [] } } })).toThrow(
      '@lugos/core.external',
    )
    expect(() =>
      parseGraph({ packages: { '@lugos/core': { lugos: [], external: [], layers: 'x' } } }),
    ).toThrow('@lugos/core.layers')
  })
})

describe('scanWorkspace', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const realGraph = (): Graph =>
    parseGraph(
      JSON.parse(readFileSync(new URL('../../dependency-graph.json', import.meta.url), 'utf8')),
    )
  const check = async () => {
    const { packages, examples } = await scanWorkspace(root)
    return checkGraph(realGraph(), packages, examples)
      .map((v) => `${v.package}: ${v.reason}`)
      .sort()
  }
  const coreManifest = JSON.stringify({
    name: '@lugos/core',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    dependencies: { '@standard-schema/spec': '1.1.0' },
  })
  const providerManifest = JSON.stringify({
    name: '@lugos/provider-http',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    dependencies: { '@lugos/core': 'workspace:*', 'eventsource-parser': '4.1.3' },
  })

  it('reads manifests and source files of packages/*', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-deps-'))
    put('packages/core/package.json', '{"name":"@lugos/core","exports":{".":"./src/index.ts"}}')
    put('packages/core/src/index.ts', "export * from '../../tools/src/index.ts'")
    put('packages/core/node_modules/x/index.ts', "import '../../../../outside'")

    const { packages } = await scanWorkspace(root)

    expect(checkGraph(graph, packages)).toEqual([
      {
        package: '@lugos/core',
        reason:
          'src/index.ts:1 imports ../../tools/src/index.ts, outside its package (rule: edges)',
      },
    ])
  })

  it('FR-A1: given an outward layer import, a stray src file, acceptance tests off the seam and import-like text in comments, strings, templates and regular expressions, when check runs, then the first three fail naming the file and the rule and only real specifiers are checked', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-a1-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', "export * from './runtime/run.ts'")
    put('packages/core/src/extra.ts', 'export const extra = 1')
    put('packages/core/src/domain/state.ts', "import { run } from '../runtime/run.ts'")
    put('packages/core/src/runtime/run.ts', "import type { S } from '../domain/state.ts'")
    put(
      'packages/core/test/acceptance/run.test.ts',
      "import { run } from '../../src/index.ts'\nimport { s } from '../../src/domain/state.ts'",
    )
    put('packages/core/test/unit/state.test.ts', "import { s } from '../../src/domain/state.ts'")
    put('packages/provider-http/package.json', providerManifest)
    put('packages/provider-http/src/index.ts', "export * from './transport/send.ts'")
    put('packages/provider-http/src/mapping/body.ts', "import { send } from '../transport/send.ts'")
    put(
      'packages/provider-http/src/transport/send.ts',
      [
        "// import x from '@lugos/hitl'",
        "/* export * from '../../../outside.ts' */",
        `const s = "import('left-pad')"`,
        `const t = \`\${\`import y from 'zod'\`} \${ {a: 'b'}.a }\``,
        "const r = /import z from 'zod'/u",
        'export const ratio = 1 / 2 / 3',
        "import { packageName } from '@lugos/core'",
        "const lazy = await import('left-pad')",
        "export * from 'zod'",
      ].join('\n'),
    )
    put(
      'packages/provider-http/test/acceptance/send.test.ts',
      "import { send } from '../../src/index.ts'\nimport { s } from '@lugos/core/src/domain/state.ts'",
    )

    expect(await check()).toEqual(
      [
        '@lugos/core: src/extra.ts is directly under src/ but is not an entry point of the exports map (rule: layers)',
        '@lugos/core: src/domain/state.ts:1 imports ../runtime/run.ts, but layer domain may import only domain (rule: layers)',
        '@lugos/core: test/acceptance/run.test.ts:2 imports ../../src/domain/state.ts, but an acceptance test reaches its own package only through an entry point (rule: acceptance seam)',
        '@lugos/provider-http: src/mapping/body.ts:1 imports ../transport/send.ts, but layer mapping may import only mapping (rule: layers)',
        '@lugos/provider-http: src/transport/send.ts:8 imports left-pad, which is not an allowed edge (rule: edges)',
        '@lugos/provider-http: src/transport/send.ts:9 imports zod, which is not an allowed edge (rule: edges)',
        '@lugos/provider-http: test/acceptance/send.test.ts:2 imports @lugos/core/src/domain/state.ts, which @lugos/core does not export (rule: entry points)',
      ].sort(),
    )
  })

  it('FR-RES29: given the graph entry of @lugos/models, a planted import of @lugos/provider-http in its src and a planted Date.now() in a runtime file other than runtime/hash.ts, when check runs, then the clean package passes and each planted violation fails with its rule', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-res29-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', 'export const x = 1')
    put(
      'packages/testing/package.json',
      '{"name":"@lugos/testing","exports":{".":"./src/index.ts"}}',
    )
    put('packages/testing/src/index.ts', "import type { ModelPort } from '@lugos/core'")
    put(
      'packages/models/package.json',
      JSON.stringify({
        name: '@lugos/models',
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
        dependencies: { '@lugos/core': 'workspace:*' },
      }),
    )
    put('packages/models/src/index.ts', "export * from './runtime/fallback-model.ts'")
    put(
      'packages/models/src/domain/retryable.ts',
      'export const retryable = (error: unknown) => error === true',
    )
    put(
      'packages/models/src/runtime/fallback-model.ts',
      "import type { ModelPort } from '@lugos/core'\nimport { retryable } from '../domain/retryable.ts'",
    )
    put(
      'packages/models/src/runtime/hash.ts',
      "export const digest = (data: Uint8Array) => crypto.subtle.digest('SHA-256', data)",
    )
    put(
      'packages/models/test/acceptance/fallback.test.ts',
      "import { fakeModel } from '@lugos/testing'\nimport { fallbackModel } from '../../src/index.ts'",
    )
    expect(await check()).toEqual([])

    put(
      'packages/models/src/runtime/routed-model.ts',
      "import { ProviderError } from '@lugos/provider-http'\nexport const now = () => Date.now()",
    )
    expect(await check()).toEqual(
      [
        '@lugos/models: src/runtime/routed-model.ts:1 imports @lugos/provider-http, which is not an allowed edge (rule: edges)',
        '@lugos/models: src/runtime/routed-model.ts:2 uses Date in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)',
      ].sort(),
    )
  })

  it('FR-CTX26: given the graph entry of @lugos/context, a planted import of @lugos/tools in its src and a planted Date.now() in a runtime file other than runtime/hash.ts, when check runs, then the graph passes and each planted violation fails with its rule', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-ctx26-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', 'export const x = 1')
    put(
      'packages/testing/package.json',
      '{"name":"@lugos/testing","exports":{".":"./src/index.ts"}}',
    )
    put('packages/testing/src/index.ts', "import type { ModelPort } from '@lugos/core'")
    put(
      'packages/context/package.json',
      JSON.stringify({
        name: '@lugos/context',
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
        dependencies: { '@lugos/core': 'workspace:*' },
      }),
    )
    put('packages/context/src/index.ts', "export * from './runtime/compaction.ts'")
    put(
      'packages/context/src/domain/redact.ts',
      "import type { Message } from '@lugos/core'\nexport const keep = (messages: Message[]) => messages",
    )
    put(
      'packages/context/src/runtime/compaction.ts',
      "import type { Middleware } from '@lugos/core'\nimport { keep } from '../domain/redact.ts'",
    )
    put(
      'packages/context/src/runtime/hash.ts',
      "export const digest = (data: Uint8Array) => crypto.subtle.digest('SHA-256', data)",
    )
    put(
      'packages/context/test/acceptance/redaction.test.ts',
      "import { fakeModel } from '@lugos/testing'\nimport { redaction } from '../../src/index.ts'",
    )
    expect(await check()).toEqual([])

    put(
      'packages/context/src/runtime/tool-selection.ts',
      "import { todoTool } from '@lugos/tools'\nexport const now = () => Date.now()",
    )
    expect(await check()).toEqual(
      [
        '@lugos/context: src/runtime/tool-selection.ts:1 imports @lugos/tools, which is not an allowed edge (rule: edges)',
        '@lugos/context: src/runtime/tool-selection.ts:2 uses Date in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)',
      ].sort(),
    )
  })

  it('FR-GOV8: given the graph entry of @lugos/governance, a planted import of @lugos/otel in its src and a planted reference to crypto in a runtime file other than runtime/cipher.ts, when check runs, then the graph passes, each planted violation fails with its rule, and every import of @lugos/hitl in the real package src is import type', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-gov8-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', 'export const x = 1')
    const manifest = (name: string, dependencies: Record<string, string>) =>
      JSON.stringify({
        name,
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
        dependencies,
      })
    put('packages/hitl/package.json', manifest('@lugos/hitl', { '@lugos/core': 'workspace:*' }))
    put('packages/hitl/src/index.ts', "import type { RunStore } from '@lugos/core'")
    put(
      'packages/testing/package.json',
      '{"name":"@lugos/testing","exports":{".":"./src/index.ts"}}',
    )
    put('packages/testing/src/index.ts', "import type { ModelPort } from '@lugos/core'")
    put(
      'packages/governance/package.json',
      manifest('@lugos/governance', { '@lugos/core': 'workspace:*', '@lugos/hitl': 'workspace:*' }),
    )
    put('packages/governance/src/index.ts', "export * from './runtime/audited.ts'")
    put(
      'packages/governance/src/domain/stores.ts',
      "import type { RunStore } from '@lugos/core'\nexport type Scope = { readonly tenant?: string }",
    )
    put(
      'packages/governance/src/runtime/audited.ts',
      "import type { ApprovalDesk } from '@lugos/hitl'\nimport type { Scope } from '../domain/stores.ts'",
    )
    put(
      'packages/governance/src/runtime/cipher.ts',
      'export const iv = () => crypto.getRandomValues(new Uint8Array(12))',
    )
    put(
      'packages/governance/test/acceptance/scoped.test.ts',
      "import { seededRandom } from '@lugos/testing'\nimport type { Scope } from '../../src/index.ts'",
    )
    expect(await check()).toEqual([])

    put(
      'packages/governance/src/runtime/encrypted.ts',
      "import { tracedAgent } from '@lugos/otel'\nexport const key = () => crypto.subtle",
    )
    expect(await check()).toEqual(
      [
        '@lugos/governance: src/runtime/encrypted.ts:1 imports @lugos/otel, which is not an allowed edge (rule: edges)',
        '@lugos/governance: src/runtime/encrypted.ts:2 uses crypto in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)',
      ].sort(),
    )

    const workspace = await scanWorkspace(join(import.meta.dirname, '../..'))
    const governance = workspace.packages.find((p) => p.name === '@lugos/governance')
    const hitlImports = (governance?.files ?? [])
      .filter((file) => file.path.startsWith('src/'))
      .flatMap((file) => file.content.split('\n'))
      .filter((line) => /from '@lugos\/hitl'/.test(line))
    expect(governance?.files.length).toBeGreaterThan(0)
    expect(hitlImports.filter((line) => !/^import type /.test(line))).toEqual([])
  })

  const forbidden: [string, string][] = [
    ['async', 'export const f = async () => 1'],
    ['await', 'export const v = await load()'],
    ['Promise', 'export type P = Promise<number>'],
    ['fetch', 'export const port = { fetch: 1 }'],
    ['setTimeout', 'setTimeout(run, 1)'],
    ['setInterval', 'setInterval(run, 1)'],
    ['queueMicrotask', 'queueMicrotask(run)'],
    ['Date', 'export const now = Date.now()'],
    ['performance', 'export const t = performance.now()'],
    ['crypto', 'export const id = crypto.randomUUID()'],
    ['globalThis', 'export const g = globalThis'],
    ['Math.random', 'export const r = Math.random()'],
  ]

  it('FR-A2: given each forbidden identifier planted in core/src/domain and provider/src/mapping and an UpdateDate identifier, when check runs, then each forbidden identifier fails naming it and its file and UpdateDate passes', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-a2-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', "export * from './domain/update.ts'")
    put('packages/provider-http/package.json', providerManifest)
    put('packages/provider-http/src/index.ts', 'export const x = 1')
    const clean = [
      'export type UpdateDate = { at: number }',
      '// Date, fetch and await in a comment',
      "const s = 'Promise Date'",
      'export const floor = Math.floor(2)',
    ].join('\n')
    put('packages/core/src/domain/update.ts', clean)
    put('packages/provider-http/src/mapping/update.ts', clean)
    const expected: string[] = []
    for (const [identifier, content] of forbidden) {
      const file = identifier.replace('.', '-')
      for (const [name, folder, layer] of [
        ['@lugos/core', 'core', 'domain'],
        ['@lugos/provider-http', 'provider-http', 'mapping'],
      ]) {
        put(`packages/${folder}/src/${layer}/${file}.ts`, content)
        expected.push(
          `${name}: src/${layer}/${file}.ts:1 uses ${identifier}, forbidden in the pure layer ${layer} (rule: purity)`,
        )
      }
    }

    expect(await check()).toEqual(expected.sort())
  })

  it('FR-A5: given a utils or helpers module, ambient time or randomness in core/src/runtime outside Clock and IdGen, and vi.mock, mock.module or a globalThis.fetch assignment in a test file, when check runs, then each fails naming the file and the rule', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-fr-a5-'))
    put('packages/core/package.json', coreManifest)
    put('packages/core/src/index.ts', "export * from './runtime/run.ts'")
    put('packages/core/src/runtime/utils.ts', 'export const u = 1')
    put('packages/core/src/domain/helpers/format.ts', 'export const h = 1')
    put(
      'packages/core/src/runtime/run.ts',
      'const a = Date.now()\nconst b = performance.now()\nconst c = Math.random()\nconst d = crypto.randomUUID()',
    )
    put('packages/core/src/runtime/clock.ts', 'export const now = () => Date.now()')
    put('packages/core/src/runtime/ids.ts', 'export const id = () => crypto.randomUUID()')
    put('packages/core/test/unit/a.test.ts', "vi.mock('../../src/index.ts')")
    put('packages/core/test/unit/b.test.ts', "mock.module('x', () => ({}))")
    put('packages/provider-http/package.json', providerManifest)
    put('packages/provider-http/src/index.ts', 'export const x = 1')
    put(
      'packages/provider-http/test/unit/c.test.ts',
      'globalThis.fetch = async () => new Response()',
    )
    put('examples/chat/d.test.ts', '\nvi.mock("@lugos/core")')

    const ambient =
      'in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)'
    const doubles = 'test doubles exist only for lugos ports (rule: test doubles)'
    expect(await check()).toEqual(
      [
        '@lugos/core: src/runtime/utils.ts is a utils or helpers module (rule: module names)',
        '@lugos/core: src/domain/helpers/format.ts is a utils or helpers module (rule: module names)',
        `@lugos/core: src/runtime/run.ts:1 uses Date ${ambient}`,
        `@lugos/core: src/runtime/run.ts:2 uses performance ${ambient}`,
        `@lugos/core: src/runtime/run.ts:3 uses Math.random ${ambient}`,
        `@lugos/core: src/runtime/run.ts:4 uses crypto ${ambient}`,
        `@lugos/core: test/unit/a.test.ts:1 uses vi.mock; ${doubles}`,
        `@lugos/core: test/unit/b.test.ts:1 uses mock.module; ${doubles}`,
        `@lugos/provider-http: test/unit/c.test.ts:1 assigns globalThis.fetch; ${doubles}`,
        `examples: examples/chat/d.test.ts:2 uses vi.mock; ${doubles}`,
      ].sort(),
    )
  })
})
