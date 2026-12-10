// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python rules of check-deps (ADR 0018, sections 6 and 8): FR-LANG37, only the standard-library
// transport may import a network module; FR-LANG15, every test class derives from lugos's offline
// test cases, never from unittest's directly.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AMBIENT_NETWORK_FILES,
  findDirectTestCases,
  findNetworkImports,
  parsePythonGraph,
  scanPythonGraph,
  scanPythonSources,
} from '../lib/deps-python.ts'
import { presentWave3, presentWave4 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const TRANSPORT = 'python/provider-http/src/lugos/provider_http/_transport/stdlib.py'
const DENY_NETWORK = 'python/testing/src/lugos/testing/_deny_network.py'
const DENY_NETWORK_SUPPORT = 'python/testing/tests/support/network.py'
const LOOPBACK = 'python/provider-http/tests/support/loopback.py'

describe('network imports', () => {
  const lines = (path: string, source: string) =>
    findNetworkImports(path, source).map(({ reason }) => reason.split(':')[0])

  it('finds every import form of a network module, and the dynamic ones', () => {
    const source = [
      'import socket',
      'import json, ssl as tls',
      'from http import client',
      'from urllib.request import urlopen',
      'import http.client',
      'from asyncio import sleep',
      'mod = importlib.import_module("socketserver")',
      "other = __import__('ftplib')",
      '',
    ].join('\n')
    expect(lines('python/core/src/lugos/core/x.py', source)).toEqual([
      'line 1',
      'line 2',
      'line 3',
      'line 4',
      'line 5',
      'line 7',
      'line 8',
    ])
  })

  it('ignores the words in strings and comments, and modules that only share a prefix', () => {
    const source = [
      '# import socket',
      'TEXT = """',
      'import ssl',
      '"""',
      'import sockets_helper',
      'from http import HTTPStatus',
      'from . import socket',
      '',
    ].join('\n')
    expect(findNetworkImports('python/core/src/lugos/core/x.py', source)).toEqual([])
  })

  it('allows the standard-library transport, the deny_network module, the support module of its tests and the loopback server of the transport tests, and only them', () => {
    expect(AMBIENT_NETWORK_FILES).toEqual([TRANSPORT, DENY_NETWORK, DENY_NETWORK_SUPPORT, LOOPBACK])
    const source = 'import socket\nimport ssl\nimport http.client\n'
    for (const path of AMBIENT_NETWORK_FILES) expect(findNetworkImports(path, source)).toEqual([])
  })

  it('given the files beside the allowed ones, in lugos.testing, provider-http and their tests, when they import socket, then each is refused', () => {
    const source = 'import socket\n'
    for (const path of [
      'python/testing/src/lugos/testing/__init__.py',
      'python/testing/src/lugos/testing/_offline.py',
      'python/testing/src/lugos/testing/_cassettes.py',
      'python/testing/tests/support/stores.py',
      'python/testing/tests/usage/test_forbid_network_access_in_tests.py',
      'python/testing/tests/unit/test_deny_network.py',
      'python/core/tests/support/network.py',
      'python/provider-http/tests/support/__init__.py',
      'python/provider-http/tests/support/cassettes.py',
      'python/provider-http/tests/transport/test_stdlib.py',
      'python/provider-http/src/lugos/provider_http/_transport/http.py',
      'python/testing/tests/support/loopback.py',
    ]) {
      expect(lines(path, source), path).toEqual(['line 1'])
    }
  })
})

describe('test classes', () => {
  it('finds a test class deriving from unittest.TestCase or IsolatedAsyncioTestCase directly', () => {
    const source = [
      'import unittest',
      'from unittest import IsolatedAsyncioTestCase',
      'from lugos.testing import OfflineAsyncTestCase, OfflineTestCase',
      'class A(unittest.TestCase):',
      '    pass',
      'class B(',
      '    IsolatedAsyncioTestCase,',
      '):',
      '    pass',
      'class C(OfflineTestCase): ...',
      'class D(OfflineAsyncTestCase, Mixin): ...',
      'class E(unittest.IsolatedAsyncioTestCase): ...',
      '',
    ].join('\n')
    expect(
      findDirectTestCases('python/core/tests/test_x.py', source).map(({ reason }) => reason),
    ).toEqual([
      'line 4: test class "A" derives from unittest.TestCase directly: derive from lugos.testing.OfflineTestCase or OfflineAsyncTestCase (ADR 0018, section 6)',
      'line 6: test class "B" derives from IsolatedAsyncioTestCase directly: derive from lugos.testing.OfflineTestCase or OfflineAsyncTestCase (ADR 0018, section 6)',
      'line 12: test class "E" derives from unittest.IsolatedAsyncioTestCase directly: derive from lugos.testing.OfflineTestCase or OfflineAsyncTestCase (ADR 0018, section 6)',
    ])
  })
})

describe('scanPythonSources', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-deps-py-'))
    put('python/core/pyproject.toml', '[project]\nname = "lugos-core"\n')
    put('python/core/src/lugos/core/__init__.py', '"""Core."""\nimport json\n')
    put('python/core/tests/test_core.py', 'from lugos.testing import OfflineTestCase\n')
    put(TRANSPORT, 'import http.client\nimport socket\nimport ssl\n')
    // lugos.testing defines the offline test cases on unittest's: its sources may.
    put(
      'python/testing/src/lugos/testing/_offline.py',
      'import unittest\nclass OfflineTestCase(unittest.TestCase): ...\n',
    )
    put('python/.venv/lib/python3.11/site-packages/x/__init__.py', 'import socket\n')
  }

  it('FR-LANG37: given Python sources and tests that import no network module outside the standard-library transport, when the no-network check runs, then it passes', async () => {
    plant()
    expect(await scanPythonSources(root)).toEqual([])
  })

  it('FR-LANG37: given import socket in lugos.core and urllib.request in a Python test, when the no-network check runs, then each fails naming the file', async () => {
    plant()
    put('python/core/src/lugos/core/_runtime/loop.py', 'import socket\n')
    put('python/core/tests/test_fetch.py', 'import urllib.request\n')
    const violations = await scanPythonSources(root)
    expect(violations.map(({ path }) => path)).toEqual([
      'python/core/src/lugos/core/_runtime/loop.py',
      'python/core/tests/test_fetch.py',
    ])
    expect(violations[0]?.reason).toBe(
      `line 1: imports the network module "socket": only ${TRANSPORT}, ${DENY_NETWORK}, ${DENY_NETWORK_SUPPORT}, ${LOOPBACK} may (ADR 0018, section 8)`,
    )
  })

  it('FR-LANG15: given a test class deriving from unittest.TestCase and one from IsolatedAsyncioTestCase directly, when check-deps runs, then each fails naming the file', async () => {
    plant()
    put('python/core/tests/test_a.py', 'import unittest\nclass T(unittest.TestCase): ...\n')
    put(
      'python/tools/tests/unit/test_b.py',
      'from unittest import IsolatedAsyncioTestCase\nclass U(IsolatedAsyncioTestCase): ...\n',
    )
    expect((await scanPythonSources(root)).map(({ path }) => path)).toEqual([
      'python/core/tests/test_a.py',
      'python/tools/tests/unit/test_b.py',
    ])
  })

  it('FR-LANG37: given the repository, when the no-network check runs, then the real Python tree passes', async () => {
    expect(await scanPythonSources(ROOT)).toEqual([])
  })
})

describe('the Python graph of check-deps', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const graph = parsePythonGraph(
    JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8')),
  )
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const manifest = (name: string, dependencies: string) =>
    `[project]\nname = "lugos-${name}"\nrequires-python = ">=3.11"\ndependencies = [${dependencies}]\n\n[tool.uv.sources]\nlugos-core = { workspace = true }\n`

  /** Two packages along the graph: tools depends on core; its tests use the offline bases. */
  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-graph-py-'))
    put('python/core/pyproject.toml', manifest('core', ''))
    put('python/core/src/lugos/core/__init__.py', 'from ._domain.events import AgentEvent\n')
    put('python/core/tests/test_core.py', 'from lugos.testing import OfflineTestCase\n')
    put('python/tools/pyproject.toml', manifest('tools', '\n  "lugos-core",\n'))
    put('python/tools/src/lugos/tools/__init__.py', 'from lugos.core import AgentEvent\n')
    put('python/tools/tests/test_tools.py', 'import lugos.testing\nfrom lugos.tools import x\n')
  }

  it('FR-LANG7: given python/ with its distributions, when the graph check runs, then the real tree passes: four distributions with the layout of ADR 0018 section 2, requires-python >=3.11 and uv_build, and no runtime dependency outside lugos along dependency-graph.json', async () => {
    expect(await scanPythonGraph(ROOT, graph)).toEqual([])
    for (const directory of ['core', 'testing', 'provider-http', 'tools']) {
      const module = directory.replace('-', '_')
      const pyproject = readFileSync(join(ROOT, 'python', directory, 'pyproject.toml'), 'utf8')
      expect(pyproject).toContain('requires-python = ">=3.11"')
      expect(pyproject).toContain('build-backend = "uv_build"')
      expect(pyproject).toContain(`module-name = "lugos.${module}"`)
      for (const file of ['LICENSE', 'LICENSE.fr', `src/lugos/${module}/__init__.py`]) {
        expect(existsSync(join(ROOT, 'python', directory, file)), file).toBe(true)
      }
      expect(existsSync(join(ROOT, 'python', directory, `src/lugos/${module}/py.typed`))).toBe(true)
      // PEP 420: lugos is a namespace shared by the four distributions.
      expect(existsSync(join(ROOT, 'python', directory, 'src/lugos/__init__.py'))).toBe(false)
    }
  })

  it('FR-LANG7: given python/ with its eight distributions, when their build requirements are read, then each names uv_build at the exact version the root pyproject.toml pins for uv.lock', () => {
    const root = readFileSync(join(ROOT, 'python', 'pyproject.toml'), 'utf8')
    const pin = root.match(/"(uv_build==[^"]+)"/)?.[1]
    expect(pin).toBe('uv_build==0.13.12')
    // With each wave-3 distribution whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const distributions = [
      ...['core', 'testing', 'provider-http', 'tools', 'hitl', 'rag', 'evals', 'otel'],
      ...presentWave3(ROOT, 'python'),
      // With each wave-4 distribution whose directory exists (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
      ...presentWave4(ROOT),
    ]
    const requires = distributions.map((directory) => {
      const pyproject = readFileSync(join(ROOT, 'python', directory, 'pyproject.toml'), 'utf8')
      return [directory, pyproject.match(/^requires = (.*)$/m)?.[1]]
    })
    expect(requires).toEqual(distributions.map((directory) => [directory, `["${pin}"]`]))
  })

  it('FR-LANG7: given an import of lugos.provider_http planted in lugos.tools and a third-party runtime dependency in a pyproject.toml, when the graph check runs, then each fails naming the file and the rule', async () => {
    plant()
    expect(await scanPythonGraph(root, graph)).toEqual([])
    put(
      'python/tools/src/lugos/tools/_runtime/agent_tool.py',
      'from lugos.provider_http import x\n',
    )
    put('python/tools/pyproject.toml', manifest('tools', '"lugos-core", "httpx>=0.28"'))
    expect(await scanPythonGraph(root, graph)).toEqual([
      {
        path: 'python/tools/pyproject.toml',
        reason:
          'depends on "httpx", which @lugos/tools does not list in "python" of dependency-graph.json',
      },
      {
        path: 'python/tools/src/lugos/tools/_runtime/agent_tool.py',
        reason:
          'line 1: imports lugos.provider_http: @lugos/tools may not depend on @lugos/provider-http (dependency-graph.json)',
      },
    ])
  })

  it('refuses a lugos dependency off the graph, a package folder with no graph entry, and lugos.testing in the core tests beyond the offline test cases', async () => {
    plant()
    put('python/core/pyproject.toml', manifest('core', '"lugos-tools"'))
    put('python/web/pyproject.toml', manifest('web', ''))
    put('python/core/tests/unit/test_wire.py', 'from lugos.testing import canonical\n')
    expect(await scanPythonGraph(root, graph)).toEqual([
      {
        path: 'python/core/pyproject.toml',
        reason:
          'depends on "lugos-tools": @lugos/core may not depend on @lugos/tools (dependency-graph.json)',
      },
      {
        path: 'python/core/tests/unit/test_wire.py',
        reason:
          'line 1: imports canonical from lugos.testing: @lugos/core may not depend on @lugos/testing (dependency-graph.json); its tests take only the offline test cases (ADR 0018, section 6)',
      },
      {
        path: 'python/web/pyproject.toml',
        reason: 'package folder "web" has no entry @lugos/web in dependency-graph.json',
      },
    ])
  })
})
