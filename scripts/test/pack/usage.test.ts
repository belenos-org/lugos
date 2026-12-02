// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE6 (plan.md, M10): the usage tests run against the installed archives. This test installs
// the workspace's archives, copies a fixture usage test into the scratch install and runs it on
// Bun; the `pack` stage of ci-local.sh runs the repository's usage tests there on Bun and on
// Node 22, 24 and 26.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installScratch, packAll } from '../../lib/pack.ts'
import { writeSboms } from '../../lib/sbom.ts'
import { installUsage } from '../../lib/usage-pack.ts'

mkdirSync('node_modules/.cache', { recursive: true })
const work = resolve(mkdtempSync('node_modules/.cache/lugos-usage-test-'))
const target = join(work, 'install')
const sources = join(work, 'sources')
afterAll(() => rmSync(work, { recursive: true, force: true }))

const usageTest = (assertion: string) =>
  [
    "import { defineAgent } from '@lugos/core'",
    "import { fakeModel } from '@lugos/testing'",
    "import { expect, it } from 'vitest'",
    '',
    "it('Given a scripted model, when the agent runs, then the run ends with its text', async () => {",
    '  const agent = defineAgent({',
    "    name: 'hello',",
    "    model: fakeModel([[{ type: 'text-delta', delta: 'Hi' }, { type: 'finish', finishReason: { unified: 'stop' } }]]),",
    '    budget: { maxSteps: 1 },',
    '  })',
    "  const result = await agent.run('Hello').result",
    `  ${assertion}`,
    '})',
    '',
  ].join('\n')

const put = (path: string, content: string) => {
  mkdirSync(join(sources, path, '..'), { recursive: true })
  writeFileSync(join(sources, path), content)
}

describe('the usage tests in the scratch install', () => {
  beforeAll(() => {
    writeSboms('.')
    const out = join(work, 'archives')
    const { archives, faults } = packAll({ root: '.', out })
    expect(faults).toEqual([])
    installScratch({ root: '.', out, archives, target })
  })

  it('FR-USE6: given a usage test and the installed archives, when it runs on Bun in the scratch install, then it passes importing lugos from the archives, and a wrong assertion fails it', () => {
    put('packages/core/test/usage/hello.test.ts', usageTest("expect(result.output).toBe('Hi')"))
    const installed = installUsage({ root: '.', sources, target })
    expect(installed.files).toEqual(['usage/core/hello.test.ts'])
    expect(installed.linked).toContain('vitest')
    // The copy imports @lugos/core from the archive, never from the workspace.
    expect(realpathSync(join(target, 'node_modules/@lugos/core'))).toBe(
      join(realpathSync(target), 'node_modules/@lugos/core'),
    )
    const passing = spawnSync(process.execPath, ['test'], { cwd: target, encoding: 'utf8' })
    expect(`${passing.stdout}${passing.stderr}`).toContain('1 pass')
    expect(passing.status).toBe(0)

    put('packages/core/test/usage/hello.test.ts', usageTest("expect(result.output).toBe('Bye')"))
    installUsage({ root: '.', sources, target })
    expect(readFileSync(join(target, 'usage/core/hello.test.ts'), 'utf8')).toContain('Bye')
    const failing = spawnSync(process.execPath, ['test'], { cwd: target, encoding: 'utf8' })
    expect(failing.status).toBe(1)
  })

  it('refuses a usage test whose third-party import the workspace does not have, naming the file and the import', () => {
    put('packages/core/test/usage/hello.test.ts', usageTest("expect(result.output).toBe('Hi')"))
    put('packages/rag/test/usage/odd.test.ts', "import 'not-a-workspace-package'\n")
    expect(() => installUsage({ root: '.', sources, target })).toThrow(
      'usage: packages/rag/test/usage/odd.test.ts imports not-a-workspace-package, which the workspace does not install',
    )
    rmSync(join(sources, 'packages/rag'), { recursive: true })
  })
})
