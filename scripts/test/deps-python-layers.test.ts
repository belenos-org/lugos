// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Python layer, purity and ambient-file rules of check-deps (ADR 0018, section 8), the same
// rules `scripts/lib/deps.ts` applies to the TypeScript packages (ADR 0003, section 1), read from
// the `layers`, `pure` and `ambient` keys of dependency-graph.json: a layer folder `_<layer>` imports
// only its own layer or inner ones; a pure layer stays synchronous and free of ambient time,
// randomness and I/O; in the runtime, only the Clock and IdGen implementations read the clock or
// randomness.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findPythonLayerViolations, parsePythonGraph, scanPythonGraph } from '../lib/deps-python.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const graph = parsePythonGraph(
  JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8')),
)
const CORE = 'python/core/src/lugos/core'
const core = graph['@lugos/core']

const check = (path: string, source: string) => {
  if (core === undefined) throw new Error('dependency-graph.json has no @lugos/core entry')
  return findPythonLayerViolations(path, source, core).map(({ reason }) => reason)
}

describe('layers', () => {
  it('given lugos.core layer folders importing inner, own and outer layers, when check-deps reads them, then only the outward imports and the imports of the package entry fail', () => {
    expect(
      check(
        `${CORE}/_runtime/loop.py`,
        [
          'from .._domain.events import AgentEvent',
          'from .._ports.model import ModelPort',
          'from .run_handle import RunHandle',
          'from lugos.core._domain.json import UNSET',
          'import json',
          '',
        ].join('\n'),
      ),
    ).toEqual([])
    expect(
      check(
        `${CORE}/_domain/events.py`,
        [
          'from .json import UNSET',
          'from .._runtime.agent import Agent',
          'from lugos.core._ports import model',
          'from .. import define_agent',
          'import lugos.core._runtime.ids',
          '',
        ].join('\n'),
      ),
    ).toEqual([
      'line 2: imports .._runtime.agent, but layer _domain may import only _domain (rule: layers)',
      'line 3: imports lugos.core._ports, but layer _domain may import only _domain (rule: layers)',
      'line 4: imports .., but layer _domain may import only _domain (rule: layers)',
      'line 5: imports lugos.core._runtime.ids, but layer _domain may import only _domain (rule: layers)',
    ])
    expect(check(`${CORE}/_ports/model.py`, 'from .._runtime.agent import Agent\n')).toEqual([
      'line 1: imports .._runtime.agent, but layer _ports may import only _domain, _ports (rule: layers)',
    ])
  })

  it('given a module directly under the package other than __init__.py and a folder that is no layer, when check-deps reads them, then each fails', () => {
    expect(check(`${CORE}/__init__.py`, 'from ._runtime.agent import Agent\n')).toEqual([])
    expect(check(`${CORE}/helpers.py`, '')).toEqual([
      `${CORE}/helpers.py is directly under the package but is not __init__.py (rule: layers)`,
    ])
    expect(check(`${CORE}/_util/strings.py`, '')).toEqual([
      `${CORE}/_util/strings.py is in no layer folder (_domain, _ports, _runtime) (rule: layers)`,
    ])
  })
})

describe('purity', () => {
  it('given a pure layer that awaits, imports time, randomness, asyncio or os, or opens a file, when check-deps reads it, then each use fails, and the words as fields, attributes, strings and comments pass', () => {
    const source = [
      'import time',
      'from datetime import datetime',
      'import random, uuid',
      'from asyncio import sleep',
      'import os.path',
      'async def later() -> None:',
      '    await sleep(0)',
      'data = open("x").read()',
      'print(data)',
      'answer = input()',
      '# import time',
      'TEXT = "await open(time)"',
      'value = call.input',
      'record = Record(input=1, open=True)',
      'handle.open()',
      'import secrets',
      'import json',
      '',
    ].join('\n')
    expect(check(`${CORE}/_domain/x.py`, source)).toEqual([
      'line 1: uses time, forbidden in the pure layer _domain (rule: purity)',
      'line 2: uses datetime, forbidden in the pure layer _domain (rule: purity)',
      'line 3: uses random, forbidden in the pure layer _domain (rule: purity)',
      'line 3: uses uuid, forbidden in the pure layer _domain (rule: purity)',
      'line 4: uses asyncio, forbidden in the pure layer _domain (rule: purity)',
      'line 5: uses os, forbidden in the pure layer _domain (rule: purity)',
      'line 6: uses async, forbidden in the pure layer _domain (rule: purity)',
      'line 7: uses await, forbidden in the pure layer _domain (rule: purity)',
      'line 8: uses open, forbidden in the pure layer _domain (rule: purity)',
      'line 9: uses print, forbidden in the pure layer _domain (rule: purity)',
      'line 10: uses input, forbidden in the pure layer _domain (rule: purity)',
      'line 16: uses secrets, forbidden in the pure layer _domain (rule: purity)',
    ])
    // The ports and the runtime are not pure: they await.
    expect(check(`${CORE}/_ports/model.py`, 'async def stream() -> None: ...\n')).toEqual([])
  })
})

describe('ambient time and randomness', () => {
  it('given runtime files reading the clock or randomness, when check-deps reads them, then only the Clock and IdGen implementations may', () => {
    const source = ['import time', 'from random import random', 'import uuid', ''].join('\n')
    const reason = (line: number, name: string) =>
      `line ${line}: uses ${name} in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)`
    expect(check(`${CORE}/_runtime/loop.py`, source)).toEqual([
      reason(1, 'time'),
      reason(2, 'random'),
      reason(3, 'uuid'),
    ])
    expect(check(`${CORE}/_runtime/ids.py`, 'import uuid\n')).toEqual([])
    expect(check(`${CORE}/_runtime/clock.py`, 'import time\n')).toEqual([])
    expect(
      check(`${CORE}/_runtime/loop.py`, 'import asyncio\nasync def run() -> None: ...\n'),
    ).toEqual([])
  })
})

describe('scanPythonGraph with the layer rules', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  it('given a planted outward import, an impure domain and an ambient runtime file in lugos.core and lugos.tools, when check-deps runs, then each fails naming the file and the rule, and lugos.testing, which has no layers, and the tests are not checked', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-layers-py-'))
    const manifest = (name: string, dependencies: string) =>
      `[project]\nname = "lugos-${name}"\ndependencies = [${dependencies}]\n`
    put('python/core/pyproject.toml', manifest('core', ''))
    put(`${CORE}/__init__.py`, 'from ._runtime.agent import Agent\n')
    put(`${CORE}/_domain/events.py`, 'import time\nfrom .._ports.model import ModelPort\n')
    put(`${CORE}/_runtime/agent.py`, 'import uuid\nfrom .._domain.events import X\n')
    put('python/core/tests/test_core.py', 'import time\nfrom lugos.core._runtime import agent\n')
    put('python/tools/pyproject.toml', manifest('tools', '"lugos-core"'))
    put('python/tools/src/lugos/tools/_domain/todo.py', 'from .._runtime.agent_tool import x\n')
    put('python/testing/pyproject.toml', manifest('testing', '"lugos-core"'))
    put('python/testing/src/lugos/testing/_clock.py', 'import time\n')
    expect(await scanPythonGraph(root, graph)).toEqual([
      {
        path: `${CORE}/_domain/events.py`,
        reason: 'line 1: uses time, forbidden in the pure layer _domain (rule: purity)',
      },
      {
        path: `${CORE}/_domain/events.py`,
        reason:
          'line 2: imports .._ports.model, but layer _domain may import only _domain (rule: layers)',
      },
      {
        path: `${CORE}/_runtime/agent.py`,
        reason:
          'line 1: uses uuid in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)',
      },
      {
        path: 'python/tools/src/lugos/tools/_domain/todo.py',
        reason:
          'line 1: imports .._runtime.agent_tool, but layer _domain may import only _domain (rule: layers)',
      },
    ])
  })
})
