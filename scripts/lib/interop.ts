// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The run writers of the `interop` stage (ADR 0018, sections 5 and 8): in each language, the tests
// that run the run cases up to their interrupt, kill point or abort and write
// `conformance/out/<language>/runs/<case>/record.json` (and `conversation.json`). The stage reruns
// only these, found by name: `tests/conformance/test_write_runs.py` in a Python package,
// `tests/conformance_write_runs.rs` in a Rust crate.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export type Language = 'python' | 'rust'
export const LANGUAGES: readonly Language[] = ['python', 'rust']

/** One writer: its file, the folder its command runs from (relative to the root), the command. */
export type Writer = { file: string; cwd: string; command: string[] }

const PYTHON_WRITER = 'tests/conformance/test_write_runs.py'
const RUST_WRITER = 'tests/conformance_write_runs.rs'

/** The package folders under `python/` or `rust/`, sorted. */
function folders(root: string, language: Language): string[] {
  const base = join(root, language)
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
}

/** The run writers of `language` in the tree at `root`, with the commands that run them. */
export function writersOf(root: string, language: Language): Writer[] {
  if (language === 'python') {
    return folders(root, 'python')
      .filter((name) => existsSync(join(root, 'python', name, PYTHON_WRITER)))
      .map((name) => ({
        file: `python/${name}/${PYTHON_WRITER}`,
        cwd: `python/${name}`,
        command: [
          join(root, 'python/.venv/bin/python'),
          ...['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'],
          ...['-p', 'test_write_runs.py'],
        ],
      }))
  }
  return folders(root, 'rust')
    .filter((name) => existsSync(join(root, 'rust', name, RUST_WRITER)))
    .map((name) => ({
      file: `rust/${name}/${RUST_WRITER}`,
      cwd: '.',
      command: [
        ...['cargo', 'test', '--offline', '--locked', '--manifest-path', 'rust/Cargo.toml'],
        ...['-p', `lugos-${name}`, '--test', 'conformance_write_runs'],
      ],
    }))
}

/** Where a language's writers put their records, relative to the root. */
export const outOf = (language: Language) => `conformance/out/${language}/runs`
