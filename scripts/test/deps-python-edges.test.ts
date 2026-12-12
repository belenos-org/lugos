// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRO3 (ADR 0024 §3 and §8): the Python edges of the wave-4 packages. `dependency-graph.json`
// gives `@lugos/ag-ui` a per-language key, `pythonLugos`, read by check-deps for Python only, so
// that the router of `lugos-ag-ui` may import `lugos.hitl` while the reference's `@lugos/ag-ui`
// keeps `@lugos/core` alone; no other package gains an edge, the protocol clients open no
// connection but through the caller's transport, and no third-party distribution enters a
// manifest or the lock but FastAPI and its ten dependencies, for `lugos-fastapi` alone
// (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parsePythonGraph, scanPythonGraph, scanPythonSources } from '../lib/deps-python.ts'
import { lockedPythonPackages } from '../lib/licences-python.ts'
import { presentWave5 } from '../lib/parity.ts'
import { parseUvLock, uvMembers } from '../lib/sbom-ports.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const graphJson: unknown = JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8'))
const graph = parsePythonGraph(graphJson)

/** FastAPI 0.168.0 and its dependencies (ADR 0029, fact 2). */
const FASTAPI_TREE = [
  'annotated-doc',
  'annotated-types',
  'anyio',
  'fastapi',
  'idna',
  'opentelemetry-api',
  'pydantic',
  'pydantic-core',
  'starlette',
  'typing-extensions',
  'typing-inspection',
]

describe('the Python edges of wave 4', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const manifest = (name: string, dependencies: readonly string[]) =>
    `[project]\nname = "lugos-${name}"\nrequires-python = ">=3.11"\ndependencies = [${dependencies.map((item) => `"${item}"`).join(', ')}]\n`
  /** A package folder with its manifest and one runtime module holding `source`. */
  const plant = (name: string, dependencies: readonly string[], source: string) => {
    const module = name.replace(/-/g, '_')
    put(`python/${name}/pyproject.toml`, manifest(name, dependencies))
    put(`python/${name}/src/lugos/${module}/__init__.py`, '')
    put(`python/${name}/src/lugos/${module}/_runtime/wire.py`, source)
  }

  it('FR-PRO3: given a planted import lugos.hitl in python/ag-ui/src and in python/a2ui/src, a planted import socket in python/mcp/src and a planted third-party dependency, when check-deps and check-licences read them, then the ag-ui import passes through pythonLugos, the a2ui one fails, the network import and the dependency fail naming the file and the rule, and the locked Python tree is still coverage, ruff and uv-build, with FastAPI and its ten dependencies once lugos-fastapi, which alone requires them, exists', async () => {
    // The reference's edges are unchanged; Python's ag-ui alone gains lugos.hitl.
    const packages = (graphJson as { packages: Record<string, { lugos: string[] }> }).packages
    expect(packages['@lugos/ag-ui']?.lugos).toEqual(['@lugos/core'])
    expect(graph['@lugos/ag-ui']?.pythonLugos).toEqual(['@lugos/hitl'])
    const others = Object.entries(graph).filter(([name, rules]) =>
      name === '@lugos/ag-ui' ? false : rules.pythonLugos !== undefined,
    )
    expect(others).toEqual([])

    root = mkdtempSync(join(tmpdir(), 'lugos-edges-py-'))
    plant('ag-ui', ['lugos-core', 'lugos-hitl'], 'from lugos.hitl import ApprovalDesk\n')
    expect(await scanPythonGraph(root, graph)).toEqual([])

    plant('a2ui', ['lugos-core', 'lugos-hitl'], 'from lugos.hitl import ApprovalDesk\n')
    plant('mcp', ['lugos-core', 'lugos-hitl'], 'import socket\n')
    plant('a2a', ['lugos-core', 'starlette>=0.40'], 'from lugos.core import HttpTransport\n')
    expect(await scanPythonGraph(root, graph)).toEqual([
      {
        path: 'python/a2a/pyproject.toml',
        reason:
          'depends on "starlette", which @lugos/a2a does not list in "python" of dependency-graph.json',
      },
      {
        path: 'python/a2ui/pyproject.toml',
        reason:
          'depends on "lugos-hitl": @lugos/a2ui may not depend on @lugos/hitl (dependency-graph.json)',
      },
      {
        path: 'python/a2ui/src/lugos/a2ui/_runtime/wire.py',
        reason:
          'line 1: imports lugos.hitl: @lugos/a2ui may not depend on @lugos/hitl (dependency-graph.json)',
      },
    ])
    expect(await scanPythonSources(root)).toEqual([
      {
        path: 'python/mcp/src/lugos/mcp/_runtime/wire.py',
        reason: expect.stringMatching(
          /^line 1: imports the network module "socket": only .* may \(ADR 0018, section 8\)$/,
        ),
      },
    ])

    // The lock holds the development tools, and FastAPI's eleven distributions once lugos-fastapi
    // exists, which no other member requires (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const lock = readFileSync(join(ROOT, 'python/uv.lock'), 'utf8')
    const fastapi = presentWave5(ROOT, 'python').includes('fastapi') ? FASTAPI_TREE : []
    expect(lockedPythonPackages(lock).map(({ name }) => name)).toEqual(
      ['coverage', 'ruff', 'uv-build', ...fastapi].sort(),
    )
    const entries = parseUvLock(lock)
    for (const name of uvMembers(entries).filter((member) => member !== 'lugos-fastapi')) {
      const needs = entries.find((entry) => entry.name === name)?.dependencies ?? []
      expect(
        needs.filter((need) => FASTAPI_TREE.includes(need.name)),
        name,
      ).toEqual([])
    }
  })
})
