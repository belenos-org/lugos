// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/corpus-write.ts <release> [<commit>] — writes `conformance/corpus/<release>/`
// of the data corpus (ADR 0023, Q5) from the published packages of that release. It needs the
// network, so it is never part of `all`: run it once per release, in the release language's
// pinned image (scripts/ci-local.sh names them), from the repository root, after
// `scripts/ci-local.sh install`, then commit the folder:
//
//   podman run --rm -v "$PWD:/app:z" -w /app "$BUN_IMAGE" bun scripts/corpus-write.ts typescript-0.9.0
//   git archive 91128970 python/testing/tests python/governance/tests |
//     podman run -i --rm -v "$PWD:/app:z" -w /app -e UV_PYTHON_DOWNLOADS=never "$UV311_IMAGE" \
//     .cache/bin/bun scripts/corpus-write.ts python-0.1.0 91128970
//   podman run --rm -v "$PWD:/app:z" -w /app "$RUST_MSRV" .cache/bin/bun scripts/corpus-write.ts rust-0.1.1
//
// Each release is installed into a scratch folder of the container's temporary directory, outside
// the repository, and its own packages write the data; the writer programs come from:
// - TypeScript: `scripts/conformance/corpus-writer.ts` with this tree's `scripts/conformance/`,
//   over `@lugos/core`, `@lugos/hitl` and `@lugos/testing` installed from npm;
// - Python: the run writer and the sealed-store writer of the interop stage as they were at the
//   commit the release was built from, read from the `git archive` on standard input (the sdists
//   hold no tests), over the distributions installed from PyPI;
// - Rust: the same two writers as the published `lugos-testing` and `lugos-governance` crates hold
//   them in their `tests/`, built from the archives crates.io serves, with their dependencies
//   resolved from crates.io.
// The writers read this tree's `conformance/fixtures/runs/` and `conformance/interop/`. The
// release's folder then holds `runs/<case>/record.json` (and `conversation.json`), the sealed
// store and its clear input under `sealed/` when the release has governance, and `release.json`
// (the installed versions, the writers); the files are formatted by Biome, which changes no value.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CORPUS, RELEASES, type Release, type ReleaseFile } from './lib/corpus.ts'

const root = process.cwd()
const release = RELEASES.find((known) => known.id === process.argv[2])
if (release === undefined) {
  console.error(`corpus-write: name one release: ${RELEASES.map((known) => known.id).join(', ')}`)
  process.exit(2)
}
const commit = process.argv[3]
if (release.language === 'python' && commit === undefined) {
  console.error('corpus-write: name the commit whose git archive is on standard input')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'lugos-corpus-'))
const src = join(scratch, 'src')
mkdirSync(join(src, 'conformance/fixtures'), { recursive: true })
cpSync(join(root, 'conformance/fixtures/runs'), join(src, 'conformance/fixtures/runs'), {
  recursive: true,
})
cpSync(join(root, 'conformance/interop'), join(src, 'conformance/interop'), { recursive: true })

/** Runs a command, or stops naming it. */
function run(
  program: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: Buffer } = {},
): string {
  const result = spawnSync(program, args, {
    cwd: options.cwd ?? scratch,
    env: { ...process.env, ...options.env },
    input: options.input,
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
    maxBuffer: 1 << 26,
  })
  if (result.status !== 0) {
    throw new Error(`${program} ${args.join(' ')} failed (exit ${result.status})`)
  }
  const out = result.stdout.toString()
  process.stdout.write(out)
  return out
}

/** The release's writers run: where they put their output, and what to record. */
type Written = {
  readonly runs: string
  readonly sealed?: string
  readonly installed: Record<string, string>
  readonly writers: readonly string[]
}

function writeTypescript(r: Release): Written {
  const ws = join(scratch, 'ws')
  mkdirSync(ws)
  const dependencies = Object.fromEntries(r.packages.map((name) => [name, r.version]))
  writeFileSync(
    join(ws, 'package.json'),
    JSON.stringify({ name: 'lugos-corpus', private: true, type: 'module', dependencies }),
  )
  run(process.execPath, ['install'], { cwd: ws })
  cpSync(join(root, 'scripts/conformance'), join(ws, 'conformance'), { recursive: true })
  const runs = join(src, 'conformance/out/typescript/runs')
  run(
    process.execPath,
    ['conformance/corpus-writer.ts', join(src, 'conformance/fixtures/runs'), runs],
    { cwd: ws },
  )
  const installed: Record<string, string> = {}
  for (const name of readdirSync(join(ws, 'node_modules/@lugos'))) {
    const manifest = JSON.parse(
      readFileSync(join(ws, 'node_modules/@lugos', name, 'package.json'), 'utf8'),
    )
    installed[`@lugos/${name}`] = manifest.version
  }
  return {
    runs,
    installed,
    writers: [
      'scripts/conformance/corpus-writer.ts, with the scripts/conformance/runs.ts of the generating tree',
    ],
  }
}

function writePython(r: Release, from: string): Written {
  run('tar', ['-x', '-C', src], { input: readFileSync(0) })
  const venv = join(scratch, 'venv')
  const env = { UV_CACHE_DIR: join(scratch, 'uv-cache') }
  run('uv', ['venv', '--python', '3.11', venv], { env })
  const python = join(venv, 'bin/python')
  const pins = r.packages.map((name) => `${name}==${r.version}`)
  run('uv', ['pip', 'install', '--python', python, ...pins], { env })
  const unittest = ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p']
  run(python, [...unittest, 'test_write_runs.py'], { cwd: join(src, 'python/testing') })
  run(python, [...unittest, 'test_sealed_interop.py', '-k', 'test_seals_the_store'], {
    cwd: join(src, 'python/governance'),
  })
  const listed: { name: string; version: string }[] = JSON.parse(
    run('uv', ['pip', 'list', '--python', python, '--format', 'json'], { env }),
  )
  return {
    runs: join(src, 'conformance/out/python/runs'),
    sealed: join(src, 'conformance/out/python/sealed/store.json'),
    installed: Object.fromEntries(
      listed
        .filter((entry) => entry.name.startsWith('lugos-'))
        .map((entry) => [entry.name, entry.version]),
    ),
    writers: [
      `python/testing/tests/conformance/test_write_runs.py at ${from}`,
      `python/governance/tests/conformance/test_sealed_interop.py (test_seals_the_store) at ${from}`,
    ],
  }
}

async function writeRust(r: Release): Promise<Written> {
  const env = { CARGO_HOME: join(scratch, 'cargo'), CARGO_TARGET_DIR: join(scratch, 'target') }
  mkdirSync(join(src, 'rust'))
  for (const name of r.packages) {
    const url = `https://static.crates.io/crates/${name}/${name}-${r.version}.crate`
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    const archive = join(scratch, `${name}.crate`)
    writeFileSync(archive, new Uint8Array(await response.arrayBuffer()))
    run('tar', ['-xzf', archive, '-C', join(src, 'rust')])
    cpSync(join(src, 'rust', `${name}-${r.version}`), join(src, 'rust', name.slice(6)), {
      recursive: true,
    })
  }
  const manifest = (folder: string) => ['--manifest-path', join(src, 'rust', folder, 'Cargo.toml')]
  run('cargo', ['test', ...manifest('testing'), '--test', 'conformance_write_runs'], { env })
  run(
    'cargo',
    [
      ...['test', ...manifest('governance'), '--test', 'conformance_sealed_interop'],
      ...['seals_the_store', '--', '--exact'],
    ],
    { env },
  )
  const installed: Record<string, string> = {}
  for (const folder of ['testing', 'governance']) {
    const lock = readFileSync(join(src, 'rust', folder, 'Cargo.lock'), 'utf8')
    for (const [, name, version] of lock.matchAll(
      /name = "(lugos-[a-z-]+)"\nversion = "([^"]+)"/g,
    )) {
      if (name !== undefined && version !== undefined) installed[name] = version
    }
  }
  return {
    runs: join(src, 'conformance/out/rust/runs'),
    sealed: join(src, 'conformance/out/rust/sealed/store.json'),
    installed,
    writers: [
      `tests/conformance_write_runs.rs of the lugos-testing ${r.version} crate`,
      `tests/conformance_sealed_interop.rs (seals_the_store) of the lugos-governance ${r.version} crate`,
    ],
  }
}

try {
  const written =
    release.language === 'typescript'
      ? writeTypescript(release)
      : release.language === 'python'
        ? writePython(release, commit ?? '')
        : await writeRust(release)
  const target = join(root, CORPUS, release.id)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  cpSync(written.runs, join(target, 'runs'), { recursive: true })
  if (written.sealed !== undefined) {
    if (!existsSync(written.sealed)) throw new Error(`${written.sealed}: the writer sealed nothing`)
    mkdirSync(join(target, 'sealed'))
    cpSync(written.sealed, join(target, 'sealed/store.json'))
    cpSync(join(src, 'conformance/interop/sealed-store.json'), join(target, 'sealed/input.json'))
  }
  const file: ReleaseFile = {
    about: `Data written by ${release.name} ${release.version}, installed from ${release.registry} (ADR 0023, Q5), by scripts/corpus-write.ts; the interop stage reads it with the current code of every language. Never edit it.`,
    language: release.language,
    version: release.version,
    registry: release.registry,
    installed: Object.fromEntries(
      Object.entries(written.installed).sort(([a], [b]) => a.localeCompare(b)),
    ),
    writers: written.writers,
  }
  writeFileSync(join(target, 'release.json'), `${JSON.stringify(file, null, 2)}\n`)
  run(process.execPath, ['node_modules/@biomejs/biome/bin/biome', 'format', '--write', target], {
    cwd: root,
  })
  console.log(`corpus-write: wrote ${CORPUS}/${release.id}`)
} catch (error) {
  console.error(`corpus-write: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
