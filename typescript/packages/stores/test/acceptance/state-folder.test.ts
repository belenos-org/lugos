// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-STO6, FR-STO7 and FR-STO8 (plan.md, M24): where `openStores({ app })` keeps its files, what
// an application that opens no store leaves behind, and the ids a JSON storage accepts.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { jsonStorage, openStores } from '../../src/index.ts'
import { runOf } from '../support/records.ts'

let folder = ''
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'lugos-state-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))
const filesIn = (root: string) =>
  readdirSync(root, { recursive: true, encoding: 'utf8' }).map((name) => join(root, name))
/** Runs a program of `test/support/` with these variables only; returns what it printed. */
function run(program: string, env: Record<string, string>, ...args: readonly string[]) {
  const path = join(import.meta.dirname, '../support', program)
  // Without the files that Bun keeps in the home directory for itself.
  const quiet = { ...env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }
  const options = { cwd: folder, env: quiet, encoding: 'utf8' } as const
  const { stdout, stderr } = spawnSync(process.execPath, [path, ...args], options)
  expect(stdout, stderr).not.toBe('')
  return JSON.parse(stdout)
}

describe('the folder of the stores', () => {
  it('FR-STO6: given XDG_STATE_HOME set, unset, empty or relative, when openStores({ app }) keeps a run, then its files are in the folder of ADR 0030, readable by their owner only; without a home directory, or with an app that is no folder name, it fails before any write and asks for a folder or a name', () => {
    const home = join(folder, 'home')
    const state = join(folder, 'state')
    const byDefault = join(home, '.local', 'state', 'desk', 'lugos')
    for (const [variable, expected] of [
      [{ XDG_STATE_HOME: state }, join(state, 'desk', 'lugos')],
      [{}, byDefault],
      [{ XDG_STATE_HOME: '' }, byDefault],
      [{ XDG_STATE_HOME: 'relative/state' }, byDefault],
    ] as const) {
      expect(run('open-app.ts', { HOME: home, ...variable }, '["desk"]')).toEqual(['kept'])
      const made = filesIn(folder)
      const runs = made.filter((path) => path.startsWith(expected) && path.endsWith('.json'))
      expect(runs, JSON.stringify(variable)).toHaveLength(1)
      for (const path of made) {
        const stat = statSync(path)
        expect((stat.mode & 0o777).toString(8), path).toBe(stat.isFile() ? '600' : '700')
      }
      for (const name of readdirSync(folder)) rmSync(join(folder, name), { recursive: true })
    }

    // A home that is no absolute path is none, as in a service without a user.
    const homeless = run('open-app.ts', { HOME: 'relative' }, '["desk"]')
    expect(homeless).toEqual([expect.stringMatching(/no home directory.*give a folder/)])
    const apps = ['', '.', '..', 'a/b', '../a', 'a\\b', 'a\0', '\ud800']
    const env = { HOME: home, XDG_STATE_HOME: state }
    const refused = run('open-app.ts', env, JSON.stringify(apps))
    expect(refused).toEqual(apps.map(() => expect.stringMatching(/ConfigError.* name/)))
    expect(readdirSync(folder)).toEqual([])
  })

  it('FR-STO7: given an application that imports the package and runs an agent without a store, when it ends, then no file was created and no variable was read', () => {
    const env = { HOME: folder, XDG_STATE_HOME: join(folder, 'state') }
    const said = run('import-only.ts', env)
    expect(said).toEqual({ ended: 'run.finished', opens: 'function', read: [] })
    expect(readdirSync(folder)).toEqual([])
  })

  it('FR-STO8: given ids that are empty, that are not well-formed, that differ only by case, or of 1,000 bytes, when they are stored in JSON, then the first two are refused and nothing is written, and the others stay distinct and readable', async () => {
    const { runs, approvals } = openStores(jsonStorage(folder))
    for (const id of ['', 'a\ud800', '\udc00b']) {
      const wrong = { code: 'config_invalid', message: expect.stringMatching(/id/) }
      await expect(runs.create(runOf(id))).rejects.toMatchObject(wrong)
      await expect(runs.load(id)).rejects.toMatchObject(wrong)
      await expect(approvals.get(id)).rejects.toMatchObject(wrong)
    }
    expect(readdirSync(folder)).toEqual([])

    const long = 'é'.repeat(499)
    const ids = ['Run', 'run', 'RUN', 'con', 'a.', 'a/b', '..', '%', '\0', `${long}xx`, `${long}xy`]
    for (const id of ids) expect(await runs.create(runOf(id)), id).toEqual({ kind: 'ok' })
    for (const id of ids) expect(await runs.load(id), id).toEqual(runOf(id))
    // Distinct where the file system ignores case, within the longest name it takes.
    const names = readdirSync(join(folder, 'kind=run', 'no-tenant'))
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(ids.length)
    expect(Math.max(...names.map((name) => name.length))).toBeLessThan(255)
    expect(names).toContain('id=run')
  })
})
