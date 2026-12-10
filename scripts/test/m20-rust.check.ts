// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED16, Rust (M20 T5, ADR 0025 §8): the Rust readers that predate the port wave refuse the two
// media records the reference writes (`conformance/fixtures/media/`) with an unknown-variant error,
// rather than resume them, panic or drop what they cannot read. It needs the toolchain:
// `scripts/ci-local.sh rs-check` runs this file in the Rust 1.85.1 image, and `bun test` does not
// collect it in the Bun image. A reader crate is planted outside the tree, with a path dependency
// on the unchanged `rust/core` and the workspace's lock file, so that cargo needs no network; it
// reads each record as `lugos_core::RunRecord`, as the corpus reader does, and adds no file under
// `rust/`.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const MEDIA = join(ROOT, 'conformance/fixtures/media')
const TIMEOUT = 300_000

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const MAIN = `//! Reads each record named on the command line as a lugos_core::RunRecord.

fn main() {
    for path in std::env::args().skip(1) {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        let file = path.rsplit('/').next().unwrap_or_default().to_owned();
        match serde_json::from_str::<lugos_core::RunRecord>(&text) {
            Ok(_) => println!("{file}\\tread"),
            Err(error) => println!("{file}\\terror\\t{error}"),
        }
    }
}
`

describe('Rust before the port wave reads no media record (M20 T5)', () => {
  it(
    'FR-MED16: given media/user-image.json and media/tool-content.json, when the unchanged Rust deserialisation of lugos_core::RunRecord reads them in the Rust image, then each returns an unknown-variant error, naming image for the user image and content for tool content; neither resumes, panics nor drops a field',
    () => {
      root = mkdtempSync(join(tmpdir(), 'lugos-m20-rust-'))
      writeFileSync(
        join(root, 'Cargo.toml'),
        [
          '[package]',
          'name = "m20-reader"',
          'version = "0.0.0"',
          'edition = "2024"',
          'publish = false',
          '',
          '[dependencies]',
          `lugos-core = { path = ${JSON.stringify(join(ROOT, 'rust/core'))} }`,
          'serde_json = "1.0.154"',
          '',
          '[workspace]',
          '',
        ].join('\n'),
      )
      copyFileSync(join(ROOT, 'rust/Cargo.lock'), join(root, 'Cargo.lock'))
      mkdirSync(join(root, 'src'))
      writeFileSync(join(root, 'src/main.rs'), MAIN)
      const files = ['user-image.json', 'tool-content.json'].map((name) => join(MEDIA, name))
      const run = spawnSync('cargo', ['run', '--quiet', '--offline', '--', ...files], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, CARGO_TARGET_DIR: join(root, 'target') },
      })
      expect(run.stderr).not.toContain('panicked')
      expect(run.status).toBe(0)
      const lines = run.stdout.trim().split('\n')
      expect(lines.map((line) => line.split('\t').slice(0, 2).join(' '))).toEqual([
        'user-image.json error',
        'tool-content.json error',
      ])
      expect(lines[0]).toMatch(/\terror\tunknown variant `image`/)
      expect(lines[1]).toMatch(/\terror\tunknown variant `content`/)
    },
    TIMEOUT,
  )
})
