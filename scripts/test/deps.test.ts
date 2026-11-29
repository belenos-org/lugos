// SPDX-License-Identifier: CECILL-C
// FR-8: packages depend only on the edges allowed in dependency-graph.json (ADR 0001, section 7).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkGraph, type Graph, scanWorkspace, type WorkspacePackage } from '../lib/deps.ts'

const graph: Graph = {
  packages: {
    '@lugos/core': { lugos: [], external: ['@standard-schema/spec'] },
    '@lugos/tools': { lugos: ['@lugos/core'], external: ['zod'] },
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
        reason: 'src/index.ts imports @lugos/tools, which is not an allowed edge',
      },
    ])
  })

  it('refuses a deep import that the target does not export', () => {
    const files = [{ path: 'src/a.ts', content: "import { x } from '@lugos/core/src/internal.ts'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason: 'src/a.ts imports @lugos/core/src/internal.ts, which @lugos/core does not export',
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
        reason: 'src/a.ts imports ../../core/src/index.ts, outside its package',
      },
    ])
  })

  it('accepts a relative import inside its package', () => {
    const files = [{ path: 'test/a.test.ts', content: "import { x } from '../src/index.ts'" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([])
  })
})

describe('third-party imports in src', () => {
  it('refuses an import of a package that is not an allowed edge', () => {
    const files = [{ path: 'src/index.ts', content: "export * from 'zod'" }]
    expect(checkGraph(graph, [core({ files })])).toEqual([
      { package: '@lugos/core', reason: 'src/index.ts imports zod, which is not an allowed edge' },
    ])
  })

  it('refuses an allowed package that the manifest does not declare', () => {
    const files = [{ path: 'src/schema.ts', content: "import { z } from 'zod/v4'" }]
    expect(checkGraph(graph, [core(), tools({ files })])).toEqual([
      {
        package: '@lugos/tools',
        reason: 'src/schema.ts imports zod/v4, which package.json does not declare',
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

describe('scanWorkspace', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads manifests and source files of packages/*', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-deps-'))
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    put('packages/core/package.json', '{"name":"@lugos/core","exports":{".":"./src/index.ts"}}')
    put('packages/core/src/index.ts', "export * from '../../tools/src/index.ts'")
    put('packages/core/node_modules/x/index.ts', "import '../../../../outside'")

    const packages = await scanWorkspace(root)

    expect(checkGraph(graph, packages)).toEqual([
      {
        package: '@lugos/core',
        reason: 'src/index.ts imports ../../tools/src/index.ts, outside its package',
      },
    ])
  })
})
