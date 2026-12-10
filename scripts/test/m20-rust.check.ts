// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED16 as amended (ADR 0026 §7) and FR-PMD14, Rust (M21 T7): the Rust reader reads the two
// media records the reference writes (`conformance/fixtures/media/`) with their parts, and fails
// closed on what it does not know: a record derived from each with a part type `audio` or a tool
// result kind `x` is an unknown-variant error naming it, never a resume, a panic or a dropped
// field. Until M21, the unchanged reader refused both records (M20 T5); the readers of Rust 0.1.1
// still do. It needs the toolchain: `scripts/ci-local.sh rs-check` runs this file in the Rust
// 1.85.1 image, and `bun test` does not collect it in the Bun image. A reader crate is planted
// outside the tree, with a path dependency on `rust/core` and the workspace's lock file, so that
// cargo needs no network; it reads each record as `lugos_core::RunRecord`, as the corpus reader
// does, writes back what it read, and adds no file under `rust/`.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const MEDIA = join(ROOT, 'conformance/fixtures/media')
const TIMEOUT = 300_000

let roots: string[] = []
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
  roots = []
})

/** A new temporary folder, removed after the test. */
function folder(prefix: string): string {
  const made = mkdtempSync(join(tmpdir(), prefix))
  roots.push(made)
  return made
}

const MAIN = `//! Reads each record named on the command line as a lugos_core::RunRecord and writes it back.

fn main() {
    for path in std::env::args().skip(1) {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        let file = path.rsplit('/').next().unwrap_or_default().to_owned();
        match serde_json::from_str::<lugos_core::RunRecord>(&text) {
            Ok(record) => {
                let written = serde_json::to_string(&record).unwrap_or_default();
                println!("{file}\\tread\\t{written}");
            }
            Err(error) => println!("{file}\\terror\\t{error}"),
        }
    }
}
`

/** The reader's line for each file, `[file, verdict, rest]`, after a run with no panic. */
function read(files: readonly string[]): string[][] {
  const root = folder('lugos-m21-rust-')
  writeFileSync(
    join(root, 'Cargo.toml'),
    [
      '[package]',
      'name = "m21-reader"',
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
  const run = spawnSync('cargo', ['run', '--quiet', '--offline', '--', ...files], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CARGO_TARGET_DIR: join(root, 'target') },
  })
  expect(run.stderr).not.toContain('panicked')
  expect(run.status).toBe(0)
  return run.stdout
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
}

const record = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(MEDIA, name), 'utf8'))

describe('Rust reads the media records and fails closed on what it does not know (M21 T7)', () => {
  it(
    'FR-PMD14: given media/user-image.json and media/tool-content.json, when the Rust deserialisation of lugos_core::RunRecord reads them in the Rust image, then both read with their parts, each written back equal to its record',
    () => {
      const names = ['user-image.json', 'tool-content.json']
      const lines = read(names.map((name) => join(MEDIA, name)))
      expect(lines.map((line) => line.slice(0, 2).join(' '))).toEqual([
        'user-image.json read',
        'tool-content.json read',
      ])
      for (const [index, name] of names.entries()) {
        expect(JSON.parse(lines[index]?.[2] ?? 'null')).toEqual(record(name))
      }
    },
    TIMEOUT,
  )

  it(
    'FR-MED16: given records derived from media/user-image.json with a part type audio and from media/tool-content.json with a tool result kind x, when the Rust deserialisation of lugos_core::RunRecord reads them in the Rust image, then each returns an unknown-variant error naming audio or x; neither resumes, panics nor drops a field',
    () => {
      const image = JSON.stringify(record('user-image.json'))
      const content = JSON.stringify(record('tool-content.json'))
      const planted = folder('lugos-m21-records-')
      const audio = image.replace('"type":"image"', '"type":"audio"')
      const kind = content.replace('"kind":"content"', '"kind":"x"')
      expect([audio === image, kind === content]).toEqual([false, false])
      writeFileSync(join(planted, 'audio.json'), audio)
      writeFileSync(join(planted, 'kind.json'), kind)
      const lines = read([join(planted, 'audio.json'), join(planted, 'kind.json')])
      expect(lines.map((line) => line.slice(0, 2).join(' '))).toEqual([
        'audio.json error',
        'kind.json error',
      ])
      expect(lines[0]?.[2]).toMatch(/unknown variant `audio`/)
      expect(lines[1]?.[2]).toMatch(/unknown variant `x`/)
    },
    TIMEOUT,
  )
})
