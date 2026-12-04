// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG40 (ADR 0018, section 8): the no-publication check reads the Rust manifests and the
// workspace's Cargo configuration, whose aliases could hide `cargo publish` behind another word.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findPublishInvocations } from '../lib/publish.ts'

describe('findPublishInvocations over the Rust tree', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  /** A clean tree whose Rust manifests mention publication only in comments and settings. */
  const fixture = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-publish-rust-'))
    put('package.json', JSON.stringify({ scripts: { check: 'bun run build' } }))
    put(
      'rust/Cargo.toml',
      '[workspace]\nmembers = ["core"]\n# Only the maintainer runs cargo publish, by hand.\n',
    )
    put('rust/core/Cargo.toml', '[package]\nname = "lugos-core"\npublish = false\n')
    put('rust/.cargo/config.toml', '[alias]\nlint = "clippy --workspace"\n[net]\noffline = true\n')
  }

  it('FR-LANG40: given Rust manifests that only mention the commands, when the check runs, then it finds no invocation', async () => {
    fixture()
    expect(await findPublishInvocations(root)).toEqual([])
  })

  it('FR-LANG40: given cargo publish and cargo owner in a Cargo.toml script, when the check runs, then each fails naming the file and line', async () => {
    fixture()
    put(
      'rust/core/Cargo.toml',
      [
        '[package]',
        'name = "lugos-core"',
        '',
        '[package.metadata.scripts]',
        'release = "cargo publish -p lugos-core"',
        'owners = "cargo owner --add someone"',
        '',
      ].join('\n'),
    )
    expect(await findPublishInvocations(root)).toEqual([
      { file: 'rust/core/Cargo.toml', line: 5, command: 'release = "cargo publish -p lugos-core"' },
      { file: 'rust/core/Cargo.toml', line: 6, command: 'owners = "cargo owner --add someone"' },
    ])
  })

  it('FR-LANG40: given a Cargo alias that runs publish or owner, when the check runs, then it fails naming the file and line', async () => {
    fixture()
    put(
      'rust/.cargo/config.toml',
      [
        '[alias]',
        'lint = "clippy --workspace"',
        'ship = "publish --allow-dirty"',
        "own = ['owner', '--add', 'someone']",
        '',
      ].join('\n'),
    )
    expect((await findPublishInvocations(root)).map(({ file, line }) => `${file}:${line}`)).toEqual(
      ['rust/.cargo/config.toml:3', 'rust/.cargo/config.toml:4'],
    )
  })
})
