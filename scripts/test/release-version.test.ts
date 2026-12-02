// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-API3 (ADR 0013, section 2): the pending changesets take every package to 1.0.0 together.
// `changeset version` runs in a scratch copy of the manifests and changesets, offline, with the
// changelog off: its changelog generator needs git, which the images lack (the runbook checks the
// changelogs on the host).
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..')

describe('the pending changesets', () => {
  let scratch = ''
  afterEach(() => rmSync(scratch, { recursive: true, force: true }))

  it('FR-API3: given a scratch copy of the repository with changelog false and the manifests at 0.0.0, when changeset version runs offline, then every manifest reads 1.0.0 and every internal dependency stays workspace:*', () => {
    scratch = mkdtempSync(join(tmpdir(), 'lugos-version-'))
    cpSync(join(ROOT, 'package.json'), join(scratch, 'package.json'))
    // The lockfile tells changesets which package manager's workspaces to read.
    cpSync(join(ROOT, 'bun.lock'), join(scratch, 'bun.lock'))
    cpSync(join(ROOT, '.changeset'), join(scratch, '.changeset'), { recursive: true })
    const config = JSON.parse(readFileSync(join(scratch, '.changeset/config.json'), 'utf8'))
    writeFileSync(
      join(scratch, '.changeset/config.json'),
      JSON.stringify({ ...config, changelog: false, commit: false }),
    )
    const names = readdirSync(join(ROOT, 'packages'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
    for (const name of names) {
      mkdirSync(join(scratch, 'packages', name), { recursive: true })
      cpSync(
        join(ROOT, 'packages', name, 'package.json'),
        join(scratch, 'packages', name, 'package.json'),
      )
    }

    const result = spawnSync(join(ROOT, 'node_modules/.bin/changeset'), ['version'], {
      cwd: scratch,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    })
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)

    expect(names).toHaveLength(13)
    for (const name of names) {
      const manifest = JSON.parse(
        readFileSync(join(scratch, 'packages', name, 'package.json'), 'utf8'),
      )
      expect(manifest.version, name).toBe('1.0.0')
      for (const [dependency, range] of Object.entries<string>(manifest.dependencies ?? {})) {
        if (dependency.startsWith('@lugos/'))
          expect(range, `${name} -> ${dependency}`).toBe('workspace:*')
      }
    }
  })
})
