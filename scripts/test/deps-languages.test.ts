// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python rules of check-deps (ADR 0018, sections 6 and 8): FR-LANG37, only the standard-library
// transport may import a network module; FR-LANG15, every test class derives from lugos's offline
// test cases, never from unittest's directly.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AMBIENT_NETWORK_FILES,
  findDirectTestCases,
  findNetworkImports,
  scanPythonSources,
} from '../lib/deps-python.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const TRANSPORT = 'python/provider-http/src/lugos/provider_http/_transport/stdlib.py'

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

  it('allows the standard-library transport, and only it', () => {
    expect(AMBIENT_NETWORK_FILES).toEqual([TRANSPORT])
    const source = 'import socket\nimport ssl\nimport http.client\n'
    expect(findNetworkImports(TRANSPORT, source)).toEqual([])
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
      `line 1: imports the network module "socket": only ${TRANSPORT} may (ADR 0018, section 8)`,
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
