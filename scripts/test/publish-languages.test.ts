// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG40 (ADR 0018, section 8): the no-publication check also refuses the Python and Rust
// publication commands, in a workflow line, a shell line and a pyproject.toml.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findPublishInvocations } from '../lib/publish.ts'

describe('findPublishInvocations over the Python and Rust commands', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  /** A clean tree whose Python manifests and scripts only mention or print the commands. */
  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-publish-languages-'))
    put('package.json', JSON.stringify({ scripts: { check: 'bun run build' } }))
    put(
      'python/pyproject.toml',
      '[project]\nname = "lugos-workspace"\n# The maintainer runs uv publish himself.\n',
    )
    put('python/core/pyproject.toml', '[project]\nname = "lugos-core"\nlicense = "CECILL-C"\n')
    put('scripts/ci-local.sh', "#!/bin/sh\n# never: twine upload\necho 'cargo publish, by hand'\n")
    put('.github/workflows/ci.yml', 'jobs:\n  python:\n    steps:\n      - run: uv sync\n')
  }

  it('FR-LANG40: given Python manifests and scripts that only mention the commands, when the check runs, then it finds no invocation', async () => {
    fixture()
    expect(await findPublishInvocations(root)).toEqual([])
  })

  it('FR-LANG40: given uv publish, twine upload, cargo publish and cargo owner in workflow lines, when the check runs, then each fails naming the file and line', async () => {
    fixture()
    put(
      '.github/workflows/release.yml',
      [
        'jobs:',
        '  release:',
        '    steps:',
        '      - run: uv publish --token "$T"',
        '      - run: twine upload dist/*',
        '      - run: cargo publish -p lugos-core',
        '      - run: cargo owner --add someone',
        '',
      ].join('\n'),
    )
    expect((await findPublishInvocations(root)).map(({ file, line }) => `${file}:${line}`)).toEqual(
      [4, 5, 6, 7].map((line) => `.github/workflows/release.yml:${line}`),
    )
  })

  it('FR-LANG40: given the commands in shell lines, when the check runs, then each fails naming the file and line', async () => {
    fixture()
    put(
      'scripts/release.sh',
      '#!/bin/sh\nuv publish python/dist/*\ntwine upload x.whl\ncargo publish\ncargo owner --list\n',
    )
    expect((await findPublishInvocations(root)).map(({ file, line }) => `${file}:${line}`)).toEqual(
      [2, 3, 4, 5].map((line) => `scripts/release.sh:${line}`),
    )
  })

  it('FR-LANG40: given a pyproject.toml script that publishes, when the check runs, then it fails naming the file and line', async () => {
    fixture()
    put(
      'python/core/pyproject.toml',
      [
        '[project]',
        'name = "lugos-core"',
        '',
        '[tool.tasks]',
        'release = "uv publish --index pypi"',
        'upload = "twine upload dist/*"',
        '',
      ].join('\n'),
    )
    expect(await findPublishInvocations(root)).toEqual([
      {
        file: 'python/core/pyproject.toml',
        line: 5,
        command: 'release = "uv publish --index pypi"',
      },
      { file: 'python/core/pyproject.toml', line: 6, command: 'upload = "twine upload dist/*"' },
    ])
  })
})
