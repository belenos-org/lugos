// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The gate tests that M23's independent judgment asked for (M23 T10, `lugos-6dg.10`, finding J4):
// two rules of ADR 0029 §9 were enforced with no case that fails them. The thresholds of Rust's
// wave 5 hold once M23 is in exit, and a wheel whose package may require one third-party
// distribution still fails on any other. This file is new after the pin `0cbacf6b`, so the pin
// record does not cover it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import {
  checkParity,
  type GuardedEntry,
  RUST_WAVE_5,
  readTestModules,
  type SuiteFile,
} from '../lib/parity.ts'
import { wheelProblems } from '../lib/py-pack.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const MAP = 'conformance/parity/rust.md'
const IN_EXIT = 'in exit (2026-12-30)'

describe('M23 T10 fixes', () => {
  it('J4: given a Rust map whose ag-ui and elysia entries are all pending, when check-parity runs with M23 in progress, then in exit, then nothing is refused before the exit, and each pending entry and each package’s threshold fails at it', async () => {
    const suite: SuiteFile[] = JSON.parse(read('conformance/spec-suite.json')).files
    const guarded: GuardedEntry[] = JSON.parse(read('conformance/guarded.json')).entries
    const wave5 = (path: string) => RUST_WAVE_5.some((name) => path.startsWith(`packages/${name}/`))
    const map = read(MAP)
      .split('\n')
      .map((line) => {
        const file = suite.find(({ path }) => wave5(path) && line.startsWith(`| \`${path}\``))
        if (file === undefined) return line
        const gaps = file.entries.map(
          (entry) => `${JSON.stringify(entry.title ?? entry.source ?? '')}: pending T4`,
        )
        return `| \`${file.path}\` | 0 / ${gaps.length} | ${gaps.join('<br>')} |`
      })
      .join('\n')
    const modules = (await readTestModules(REPOSITORY, 'rust')).filter(
      (module) => !module.ports.some(wave5),
    )
    const problemsAt = (status: string) =>
      checkParity({
        mapPath: MAP,
        map,
        suite,
        modules,
        guarded,
        divergences: [...read('conformance/divergences.md').matchAll(/^\| (D-\d+) \|/gm)].map(
          (match) => match[1] ?? '',
        ),
        status: 'done (2026-12-06)',
        wave3Status: 'done (2026-12-08)',
        wave4Status: 'done (2026-12-11)',
        wave5Status: status,
        language: 'rust',
      })
    const thresholds = (status: string) =>
      problemsAt(status).filter((problem) => problem.includes(': wave 5: '))
    const pending = (status: string) =>
      problemsAt(status).filter((problem) =>
        problem.endsWith(`is pending while the milestone is ${status}`),
      )
    const counted = (name: string) =>
      suite
        .filter(({ path }) => path.startsWith(`packages/${name}/test/usage/`))
        .reduce((sum, { entries }) => sum + entries.length, 0)

    expect(thresholds('in progress')).toEqual([])
    expect(pending('in progress')).toEqual([])
    for (const name of RUST_WAVE_5) {
      expect(
        pending(IN_EXIT).filter((problem) => problem.includes(`packages/${name}/`)),
      ).not.toEqual([])
    }
    const atExit = thresholds(IN_EXIT)
    for (const name of RUST_WAVE_5) {
      expect(counted(name), name).toBeGreaterThan(0)
      expect(atExit).toContain(
        `${MAP}: wave 5: ${name}: 0 of ${counted(name)} counted usage entries ported`,
      )
    }
  })

  it('J4: given a wheel whose package may require fastapi, when it requires fastapi and another distribution, then py-pack fails on the other alone', () => {
    const wheel = 'lugos_fastapi-0.1.0-py3-none-any.whl'
    const names = ['LICENSE', 'LICENSE.fr'].map(
      (name) => `lugos_fastapi-0.1.0.dist-info/licenses/${name}`,
    )
    const metadata = (...requires: string[]) =>
      [
        'License-Expression: CECILL-C',
        'Requires-Python: >=3.11',
        ...requires.map((requirement) => `Requires-Dist: ${requirement}`),
      ].join('\n')
    const problems = (...requires: string[]) =>
      wheelProblems(
        wheel,
        'lugos.fastapi',
        [...names, 'lugos/fastapi/py.typed'],
        metadata('lugos-ag-ui', ...requires),
        ['fastapi'],
      )
    expect(problems('fastapi>=0.166,<1')).toEqual([])
    expect(problems('fastapi>=0.166,<1', 'httpx>=0.27', 'fastapi-cli')).toEqual([
      `${wheel}: Requires-Dist httpx>=0.27 is outside lugos`,
      `${wheel}: Requires-Dist fastapi-cli is outside lugos`,
    ])
  })
})
