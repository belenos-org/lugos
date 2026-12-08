// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// rs-check (ADR 0018, sections 7 and 8; FR-LANG19, FR-LANG26, FR-LANG37): over the workspace
// `rust/`, offline and locked, with the toolchain of the MSRV image:
// - `cargo fmt --check`;
// - `cargo clippy` over every target with `-D warnings` and `unsafe_code` forbidden, which also
//   applies rust/clippy.toml: every `std::net` type and method is disallowed;
// - `cargo clippy` over the libraries and binaries, outside tests, with `missing_docs`,
//   `clippy::unwrap_used`, `clippy::expect_used` and `clippy::panic` denied;
// - both Clippy runs again with `--all-features`, for the feature `ureq` of provider-http (ADR 0022,
//   section 5);
// - the doctests (`cargo test --doc`), `compile_fail` ones included;
// - `cargo metadata`, written to .cache/rust/metadata.json for the licence check.
// The rules are given on the command line, so a crate cannot loosen them; each crate also states
// `#![forbid(unsafe_code)]` and `#![deny(missing_docs)]` (ADR 0018, section 7).
import { spawnSync } from 'node:child_process'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { METADATA_PATH } from './licences-rust.ts'

export type RustCheckViolation = { path: string; reason: string }

const OFFLINE = ['--workspace', '--offline', '--locked']
export const CLIPPY_ALL_TARGETS = ['-D', 'warnings', '-F', 'unsafe_code']
export const CLIPPY_OUTSIDE_TESTS = [
  ...CLIPPY_ALL_TARGETS,
  '-D',
  'missing_docs',
  '-D',
  'clippy::unwrap_used',
  '-D',
  'clippy::expect_used',
  '-D',
  'clippy::panic',
]

/** The diagnostics of `--message-format=short` (`core/src/lib.rs:3:5: error: …`), paths from the root. */
export function shortDiagnostics(output: string, prefix: string): RustCheckViolation[] {
  const found: RustCheckViolation[] = []
  for (const line of output.split('\n')) {
    const match = /^([^\s:][^:]*\.rs):(\d+):\d+: (?:error|warning)(?:\[[\w:]+\])?: (.+)$/.exec(line)
    if (match) found.push({ path: `${prefix}/${match[1]}:${match[2]}`, reason: match[3] ?? '' })
  }
  return found
}

/** The files `cargo fmt --check` would change (`Diff in /path/file.rs:3:` or `… at line 3:`). */
export function formatDiffs(output: string, root: string): RustCheckViolation[] {
  const found: RustCheckViolation[] = []
  for (const line of output.split('\n')) {
    const match = /^Diff in (.+?\.rs)(?::(\d+)| at line (\d+))?:?$/.exec(line.trim())
    if (!match) continue
    const file = relative(root, resolve(root, 'rust', match[1] ?? ''))
    found.push({
      path: `${file}:${match[2] ?? match[3] ?? '1'}`,
      reason: 'is not formatted as rustfmt formats it: run cargo fmt',
    })
  }
  return found
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

/**
 * Every rs-check rule over `root/rust`; `skipped` when there is no workspace yet (the crates
 * come with T12b). The tools' own output goes to this process's standard error.
 */
export async function checkRust(
  root: string,
): Promise<{ skipped: boolean; violations: RustCheckViolation[] }> {
  const workspace = join(root, 'rust')
  if (!(await exists(join(workspace, 'Cargo.toml')))) return { skipped: true, violations: [] }
  const violations: RustCheckViolation[] = []
  const run = (args: string[]) => {
    const result = spawnSync('cargo', args, {
      cwd: workspace,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })
    process.stderr.write(result.stderr ?? '')
    return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
  }
  const failed = (step: string, status: number | null, found: RustCheckViolation[]) => {
    if (status === 0) return
    violations.push(
      ...(found.length > 0 ? found : [{ path: 'rust', reason: `${step} failed (exit ${status})` }]),
    )
  }

  const format = run(['fmt', '--all', '--check'])
  failed('cargo fmt --check', format.status, formatDiffs(format.output, root))
  for (const [step, targets, rules] of [
    ['cargo clippy --all-targets', ['--all-targets'], CLIPPY_ALL_TARGETS],
    ['cargo clippy --lib --bins', ['--lib', '--bins'], CLIPPY_OUTSIDE_TESTS],
    // ADR 0022, section 5: the feature `ureq` of provider-http, with the same rules.
    [
      'cargo clippy --all-targets --all-features',
      ['--all-targets', '--all-features'],
      CLIPPY_ALL_TARGETS,
    ],
    [
      'cargo clippy --lib --bins --all-features',
      ['--lib', '--bins', '--all-features'],
      CLIPPY_OUTSIDE_TESTS,
    ],
  ] as const) {
    const clippy = run(['clippy', ...OFFLINE, ...targets, '--message-format=short', '--', ...rules])
    failed(step, clippy.status, shortDiagnostics(clippy.output, 'rust'))
  }
  const doc = run(['test', ...OFFLINE, '--doc'])
  failed('cargo test --doc (the doctests)', doc.status, [])
  const metadata = spawnSync(
    'cargo',
    ['metadata', '--offline', '--locked', '--format-version', '1'],
    {
      cwd: workspace,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    },
  )
  if (metadata.status === 0) {
    await mkdir(join(root, '.cache', 'rust'), { recursive: true })
    await writeFile(join(root, METADATA_PATH), metadata.stdout)
  } else {
    process.stderr.write(metadata.stderr ?? '')
    failed('cargo metadata --offline --locked', metadata.status, [])
  }

  const seen = new Set<string>()
  return {
    skipped: false,
    violations: violations.filter(({ path, reason }) => {
      const key = `${path}\n${reason}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }),
  }
}
