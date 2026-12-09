// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/rs-pack.ts — the `rs-pack` stage (FR-LANG29; ADR 0018, section 8), in the
// stable Rust image, offline: `cargo package --workspace` packs and verifies the four crates
// (each crate that depends on the unpublished `lugos-core` is verified against the archives of the
// same run, which cargo serves from a local registry), in its own target folder
// (`.cache/rs-pack-verify`), cleared first of the lugos crates' builds and of their copies unpacked
// in CARGO_HOME, since cargo would reuse both at the same version (`clearStaleLugos`); each `.crate` is read back
// (`scripts/lib/rs-pack.ts`), unpacked into `.cache/rs-pack-<crate>/`, dated now rather than with
// the fixed date cargo gives every file, so that cargo never reuses a build of earlier contents
// (two levels below the root, so that the tests find `conformance/` and the cassettes where the
// workspace's tests do, and `rust/clippy.toml`, copied to `.cache/clippy.toml`, where a usage test
// reads the workspace's network rules), and its usage tests are built and run against the unpacked
// crates, every lugos dependency patched to its archive. It prints no publish command and runs
// none. Exits 1 on any problem.
import { spawnSync } from 'node:child_process'
import { copyFileSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cargoReferenceProblems } from './lib/compatibility.ts'
import {
  clearStaleLugos,
  crateProblems,
  crateSbomProblems,
  unpackCrate,
  usageTestsOf,
} from './lib/rs-pack.ts'
import { publishProblems } from './lib/rs-publish.ts'
import { writeRustSboms } from './lib/sbom-ports.ts'

const root = process.cwd()
const pin = JSON.parse(readFileSync(join(root, 'conformance/pin.json'), 'utf8')).commit as string
const workspace = join(root, 'rust')
const verify = join(root, '.cache', 'rs-pack-verify')
const packaged = join(verify, 'package')

const run = (program: string, args: string[], cwd = root) => {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

rmSync(packaged, { recursive: true, force: true })
clearStaleLugos(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), verify)
// Each crate ships its SBOM (ADR 0018, amendment of 2026-12-08), written at its root from this
// image's own `cargo metadata`, offline and frozen, so that it describes the lock being packed.
const metadata = run('cargo', [
  ...['metadata', '--format-version', '1', '--frozen', '--offline', '--all-features'],
  ...['--manifest-path', join(workspace, 'Cargo.toml')],
])
if (metadata.status !== 0) {
  console.error(`rs-pack: cargo metadata failed: ${metadata.stderr}`)
  process.exit(1)
}
for (const path of writeRustSboms(root, JSON.parse(metadata.stdout)))
  console.log(`rs-pack: ${path}`)

// The tree was checked by the stages before; the images have no git to tell clean from dirty.
const pack = spawnSync(
  'cargo',
  ['package', '--workspace', '--offline', '--locked', '--allow-dirty', '--target-dir', verify],
  { cwd: workspace, stdio: 'inherit' },
)
if (pack.status !== 0) {
  console.error(`rs-pack: cargo package --workspace failed (exit ${pack.status})`)
  process.exit(1)
}

const problems: string[] = []
const crates: { name: string; directory: string; tests: string[] }[] = []
for (const archive of readdirSync(packaged)
  .filter((file) => file.endsWith('.crate'))
  .sort()) {
  const path = join(packaged, archive)
  const files = run('tar', ['tzf', path])
    .stdout.split('\n')
    .filter((line) => line !== '')
  const top = files[0]?.split('/')[0] ?? ''
  const manifest = run('tar', ['xzf', path, '-O', `${top}/Cargo.toml`]).stdout
  problems.push(
    ...crateProblems(archive, files, manifest),
    ...crateSbomProblems(archive, files),
    ...publishProblems(archive, manifest),
    ...cargoReferenceProblems(archive, manifest, pin),
  )
  const name = /^name\s*=\s*"([^"]+)"/m.exec(manifest)?.[1] ?? top
  const directory = join(root, '.cache', `rs-pack-${name}`)
  const unpacked = unpackCrate(path, directory)
  if (unpacked !== undefined) problems.push(`${archive}: ${unpacked}`)
  crates.push({ name, directory, tests: usageTestsOf(files) })
  console.log(
    `rs-pack: ${archive}: ${files.length} files, ${usageTestsOf(files).length} usage tests`,
  )
}

copyFileSync(join(workspace, 'clippy.toml'), join(root, '.cache', 'clippy.toml'))
const patches = crates.flatMap(({ name, directory }) => [
  '--config',
  `patch.crates-io.${name}.path=${JSON.stringify(directory)}`,
])
for (const { name, directory, tests } of crates) {
  if (tests.length === 0) continue
  const result = spawnSync(
    'cargo',
    [
      ...['test', '--offline', '--manifest-path', join(directory, 'Cargo.toml')],
      ...['--target-dir', join(root, '.cache', 'rs-pack-target'), ...patches],
      ...tests.flatMap((test) => ['--test', test]),
    ],
    { cwd: root, stdio: 'inherit' },
  )
  if (result.status !== 0)
    problems.push(
      `${name}: the usage tests failed against the packaged crates (exit ${result.status})`,
    )
}

for (const problem of problems) console.error(`rs-pack: ${problem}`)
console.log(
  problems.length === 0
    ? `rs-pack: ${crates.length} crates packed and verified; every usage test passed against them`
    : `rs-pack: ${problems.length} problem(s)`,
)
process.exitCode = problems.length === 0 ? 0 : 1
