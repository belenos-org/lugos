// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PK4: the archives, installed as npm would lay them out, import and run (ADR 0013, section 5).
// This test installs the workspace's archives into a scratch install of its own and runs the
// smoke program on Bun; the `pack` stage of ci-local.sh runs the same program on Bun and on
// Node 22, 24 and 26 against node_modules/.cache/lugos-pack/.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveReference } from '../../lib/layout.ts'
import { installScratch, packAll } from '../../lib/pack.ts'
import { writeSboms } from '../../lib/sbom.ts'

mkdirSync('node_modules/.cache', { recursive: true })
const work = resolve(mkdtempSync('node_modules/.cache/lugos-pack-test-'))
const target = join(work, 'install')
afterAll(() => {
  rmSync(work, { recursive: true, force: true })
  // The planted link below makes the smoke write its probe into the workspace sources.
  rmSync(resolveReference('packages/core/.lugos-smoke-probe.mjs'), { force: true })
})

const smoke = () =>
  spawnSync(process.execPath, ['scripts/test/pack/smoke.ts', target], { encoding: 'utf8' })

describe('the scratch install', () => {
  beforeAll(() => {
    writeSboms('.')
    const out = join(work, 'archives')
    const { archives, faults } = packAll({ root: '.', out })
    expect(faults).toEqual([])
    installScratch({ root: '.', out, archives, target })
  })

  it('FR-PK4: given the scratch install, when the smoke program imports every third-party dependency from each archive, every entry point, and runs an agent with a tool, then all resolve inside the scratch install and the run ends end with the tool result; with one link removed, or one link into the workspace sources, it fails naming the package and the dependency', () => {
    const passing = smoke()
    expect(passing.stderr).toBe('')
    expect(passing.status).toBe(0)
    expect(passing.stdout).toContain('16 packages')
    expect(passing.stdout).toContain('run: end, output "sum=5"')

    // A link into the workspace's sources resolves, but not to what was packed.
    rmSync(join(target, 'node_modules/@lugos/core'), { recursive: true, force: true })
    symlinkSync(
      resolve(resolveReference('packages/core')),
      join(target, 'node_modules/@lugos/core'),
    )
    const fromSources = smoke()
    expect(fromSources.status).toBe(1)
    expect(fromSources.stderr).toMatch(
      /smoke: [^\n]*@lugos\/core resolves to [^\n]*, outside the scratch install/,
    )

    rmSync(join(target, 'node_modules/@modelcontextprotocol/client'))
    const failing = smoke()
    expect(failing.status).toBe(1)
    expect(failing.stderr).toContain(
      'smoke: @lugos/mcp: dependency @modelcontextprotocol/client is not linked in the scratch install',
    )
  })
})
