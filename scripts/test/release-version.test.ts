// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-API3 (ADR 0013, section 2, as amended): the pending changesets take every package to one
// next version together. `changeset version` runs in a scratch copy of the
// manifests and changesets, offline, with the changelog off: its changelog generator needs git,
// which the images lack (the runbook checks the changelogs on the host).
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
import { resolveReference } from '../lib/layout.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const manifestOf = (name: string) => resolveReference(`packages/${name}/package.json`)
const NAMES = readdirSync(join(ROOT, resolveReference('packages/')), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
const BUMPS = ['patch', 'minor', 'major'] as const
type Bump = (typeof BUMPS)[number]

/** The semver bump, written here so the expectation does not come from changesets itself. */
function bumped(version: string, bump: Bump): string {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** The highest bump the changesets in `directory` ask for, if any. */
function highestBump(directory: string): Bump | undefined {
  let highest = -1
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.md'))) {
    if (file === 'README.md') continue
    const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(directory, file), 'utf8'))?.[1]
    for (const match of front?.matchAll(/:\s*(patch|minor|major)\s*$/gm) ?? []) {
      highest = Math.max(highest, BUMPS.indexOf(match[1] as Bump))
    }
  }
  return highest === -1 ? undefined : BUMPS[highest]
}

describe('the pending changesets', () => {
  let scratch = ''
  afterEach(() => rmSync(scratch, { recursive: true, force: true }))

  /** Copies the manifests and changesets, optionally replacing both, and runs `changeset version`. */
  const versionInScratch = (replace?: { version: string; changeset: string }) => {
    scratch = mkdtempSync(join(tmpdir(), 'lugos-version-'))
    cpSync(join(ROOT, 'package.json'), join(scratch, 'package.json'))
    // The lockfile tells changesets which package manager's workspaces to read.
    cpSync(join(ROOT, 'bun.lock'), join(scratch, 'bun.lock'))
    mkdirSync(join(scratch, '.changeset'))
    const config = JSON.parse(readFileSync(join(ROOT, '.changeset/config.json'), 'utf8'))
    writeFileSync(
      join(scratch, '.changeset/config.json'),
      JSON.stringify({ ...config, changelog: false, commit: false }),
    )
    if (replace === undefined) {
      cpSync(join(ROOT, '.changeset'), join(scratch, '.changeset'), {
        recursive: true,
        filter: (source) => !source.endsWith('config.json'),
      })
    } else writeFileSync(join(scratch, '.changeset/next.md'), replace.changeset)
    for (const name of NAMES) {
      const manifest = JSON.parse(readFileSync(join(ROOT, manifestOf(name)), 'utf8'))
      if (replace !== undefined) manifest.version = replace.version
      mkdirSync(join(scratch, manifestOf(name), '..'), { recursive: true })
      writeFileSync(join(scratch, manifestOf(name)), JSON.stringify(manifest))
    }
    const result = spawnSync(join(ROOT, 'node_modules/.bin/changeset'), ['version'], {
      cwd: scratch,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    })
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    return NAMES.map((name) => ({
      name,
      manifest: JSON.parse(readFileSync(join(scratch, manifestOf(name)), 'utf8')),
    }))
  }

  const expectOneVersion = (versioned: ReturnType<typeof versionInScratch>, version: string) => {
    expect(versioned).toHaveLength(16)
    for (const { name, manifest } of versioned) {
      expect(manifest.version, name).toBe(version)
      for (const [dependency, range] of Object.entries<string>(manifest.dependencies ?? {})) {
        if (dependency.startsWith('@lugos/'))
          expect(range, `${name} -> ${dependency}`).toBe('workspace:*')
      }
    }
  }

  it('FR-API3: given a scratch copy of the repository with changelog false and the pending changesets, when changeset version runs offline, then every manifest reads the one next version and every internal dependency stays workspace:*', () => {
    const current = JSON.parse(readFileSync(join(ROOT, manifestOf('core')), 'utf8')).version
    const bump = highestBump(join(ROOT, '.changeset'))
    if (bump === undefined) {
      // Nothing pending (just after a release): changeset version refuses to run, and the group
      // must already share one version.
      const manifests = NAMES.map((name) => ({
        name,
        manifest: JSON.parse(readFileSync(join(ROOT, manifestOf(name)), 'utf8')),
      }))
      expectOneVersion(manifests, current)
      return
    }
    expectOneVersion(versionInScratch(), bumped(current, bump))
  })

  it('FR-API3: after 1.0.0, a minor changeset for one package moves the whole fixed group to 1.1.0', () => {
    const changeset = "---\n'@lugos/rag': minor\n---\n\nA new option.\n"
    expectOneVersion(versionInScratch({ version: '1.0.0', changeset }), '1.1.0')
  })
})
