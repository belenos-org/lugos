// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RL1 (ADR 0013, section 7): nothing in the repository invokes a publication; only the
// maintainer publishes, from his machine.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findPublishInvocations } from '../lib/publish.ts'

const ROOT = join(import.meta.dirname, '..', '..')

describe('findPublishInvocations', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  /** A clean tree: printed commands, comments and documents are not invocations. */
  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-publish-'))
    put(
      'package.json',
      JSON.stringify({ scripts: { check: 'bun run build', pack: 'bun scripts/pack.ts' } }),
    )
    put('packages/core/package.json', JSON.stringify({ name: '@lugos/core' }))
    put(
      'scripts/pack.ts',
      [
        "import { spawnSync } from 'node:child_process'",
        "spawnSync('bun', ['pm', 'pack', '--destination', '.pack'])",
        "console.log('npm publish .pack/lugos-core-1.0.0.tgz --access public')",
        '// The maintainer runs `npm publish` himself.',
        '',
      ].join('\n'),
    )
    put(
      'scripts/ci-local.sh',
      "#!/bin/sh\n# never: npm publish\necho 'publish with npm publish, by hand'\nbun install\n",
    )
    put(
      '.github/workflows/ci.yml',
      'jobs:\n  gates:\n    steps:\n      - run: scripts/ci-local.sh check\n',
    )
    put('docs/releasing.md', 'Run `npm publish <archive>`.\n')
  }

  it('FR-RL1: given scripts that only print or mention publish commands, when the check runs, then it finds no invocation', async () => {
    fixture()
    expect(await findPublishInvocations(root)).toEqual([])
  })

  it('FR-RL1: given a workflow run line that publishes, when the check runs, then it fails naming the file and line', async () => {
    fixture()
    put(
      '.github/workflows/release.yml',
      'jobs:\n  release:\n    steps:\n      - run: npm publish --access public\n',
    )
    expect(await findPublishInvocations(root)).toEqual([
      { file: '.github/workflows/release.yml', line: 4, command: 'npm publish --access public' },
    ])
  })

  it('FR-RL1: given a package.json script that publishes, when the check runs, then it fails naming the file and the script', async () => {
    fixture()
    put(
      'packages/core/package.json',
      JSON.stringify({ name: '@lugos/core', scripts: { release: 'bun publish' } }, null, 2),
    )
    expect(await findPublishInvocations(root)).toEqual([
      { file: 'packages/core/package.json', line: 4, command: 'bun publish' },
    ])
  })

  it('FR-RL1: given a script that spawns a publish, when the check runs, then it fails naming the file and line', async () => {
    fixture()
    put(
      'scripts/release.ts',
      "import { spawnSync } from 'node:child_process'\n\nspawnSync('npm', ['publish', archive])\n",
    )
    expect(await findPublishInvocations(root)).toEqual([
      { file: 'scripts/release.ts', line: 3, command: "spawnSync('npm', ['publish', archive])" },
    ])
  })

  it('FR-RL1: given a spawn whose command is a variable and whose arguments publish, when the check runs, then it fails naming the file and line', async () => {
    fixture()
    put(
      'scripts/release.ts',
      [
        "import { execFileSync, spawnSync } from 'node:child_process'",
        "const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'",
        "spawnSync(npm, ['publish', archive])",
        "execFileSync(npm, ['dist-tag', 'add', '@lugos/core@0.9.0', 'next'])",
        "spawnSync(npm, ['pack', '--pack-destination', 'publish'])",
        '',
      ].join('\n'),
    )
    expect((await findPublishInvocations(root)).map(({ file, line }) => `${file}:${line}`)).toEqual(
      ['scripts/release.ts:3', 'scripts/release.ts:4'],
    )
  })

  it('finds a Bun shell publish, a dist-tag, a changeset publish and a shell script line', async () => {
    fixture()
    put('scripts/a.ts', 'await $`changeset publish`\n')
    put('scripts/b.ts', "Bun.spawn(['npm', 'dist-tag', 'add', '@lugos/core@1.0.0', 'next'])\n")
    put('scripts/release.sh', '#!/bin/sh\nset -eu\nnpm publish "$archive"\n')
    expect((await findPublishInvocations(root)).map(({ file, line }) => `${file}:${line}`)).toEqual(
      ['scripts/a.ts:1', 'scripts/b.ts:1', 'scripts/release.sh:3'],
    )
  })
})

describe('the repository', () => {
  it('FR-RL1: given the repository, when the check runs, then no script, workflow or package script invokes a publication', async () => {
    expect(await findPublishInvocations(ROOT)).toEqual([])
  })
})
