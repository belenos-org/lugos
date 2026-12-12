// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG17 (ADR 0018, section 8): `py-pack` builds each Python distribution offline (`uv build`,
// from the uv cache that `install` filled), inspects its wheel, installs the wheels into a fresh
// virtual environment and runs each package's usage tests against them, from the package folder,
// whose `src/` is not on the path: the tests import lugos as an application that installed it. The
// third-party distributions a package requires (the `python` key of dependency-graph.json) come
// from the uv cache, at the versions and hashes of python/uv.lock (ADR 0029 §9).
import { spawnSync } from 'node:child_process'
import {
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
import { wheelReferenceProblems } from './compatibility.ts'
import { parsePythonGraph } from './deps-python.ts'
import { normalisePythonName, readEnvironment } from './licences-python.ts'
import {
  ADD_WHEEL_SBOM,
  parseUvLock,
  pythonSbom,
  uvLicences,
  uvMembers,
  wheelSbomProblems,
} from './sbom-ports.ts'
import { pythonPackageDirectories } from './size-languages.ts'

/**
 * The problems of one wheel, from its file names and its METADATA text, each naming the wheel.
 * `allowed` names the third-party distributions its package may require (ADR 0029 §9).
 */
export function wheelProblems(
  wheel: string,
  module: string,
  names: readonly string[],
  metadata: string,
  allowed: readonly string[] = [],
): string[] {
  const problems: string[] = []
  for (const licence of ['LICENSE', 'LICENSE.fr']) {
    if (!names.some((name) => name.endsWith(`.dist-info/licenses/${licence}`))) {
      problems.push(`${wheel}: no ${licence} in the wheel's licenses`)
    }
  }
  const typed = `${module.replaceAll('.', '/')}/py.typed`
  if (!names.includes(typed)) problems.push(`${wheel}: no ${typed}`)
  const fields = metadata.split('\n').map((line) => line.trim())
  for (const field of ['License-Expression: CECILL-C', 'Requires-Python: >=3.11']) {
    if (!fields.includes(field)) problems.push(`${wheel}: METADATA lacks ${field}`)
  }
  for (const line of fields) {
    const requirement = /^Requires-Dist:\s*(.+)$/.exec(line)?.[1]
    if (requirement === undefined || requirement.includes('extra ==')) continue
    const name = normalisePythonName(/^[\w.-]+/.exec(requirement)?.[0] ?? '')
    if (!/^lugos-[a-z-]+\b/.test(requirement) && !allowed.includes(name)) {
      problems.push(`${wheel}: Requires-Dist ${requirement} is outside lugos`)
    }
  }
  return problems
}

/** Writes the SBOM file `sbom` into `wheel`, at its PEP 770 place, with its RECORD line. */
export function addSbomToWheel(python: string, wheel: string, sbom: string): void {
  const result = spawnSync(python, ['-c', ADD_WHEEL_SBOM, wheel, sbom], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`cannot add the SBOM to ${wheel}: ${result.stderr}`)
}

/**
 * Writes its SBOM into each lugos wheel of the folder `dist` (ADR 0018, amendment of 2026-12-08),
 * as PEP 770 lets a tool that modifies a wheel do, since uv_build writes none, then reads each
 * wheel back. The SBOM comes from `python/uv.lock`, the licences of registry packages from
 * `python/.venv`. Returns the problems, each naming its wheel. py-pack runs it on the wheels it
 * tests; `scripts/sbom.ts --wheels <dir>` runs it on the wheels of a release.
 */
export async function addWheelSboms(root: string, python: string, dist: string): Promise<string[]> {
  const locked = parseUvLock(readFileSync(join(root, 'python', 'uv.lock'), 'utf8'))
  const { dists } = await readEnvironment(join(root, 'python', '.venv'))
  const licenceOf = uvLicences(root, locked, dists ?? [])
  const members = new Map(uvMembers(locked).map((name) => [name.replaceAll('-', '_'), name]))
  const problems: string[] = []
  const scratch = mkdtempSync(join(tmpdir(), 'lugos-wheel-sbom-'))
  try {
    for (const wheel of readdirSync(dist)
      .filter((file) => file.endsWith('.whl'))
      .sort()) {
      const name = members.get(wheel.split('-')[0] ?? '')
      if (name === undefined) {
        problems.push(`${wheel}: not a distribution of python/uv.lock`)
        continue
      }
      const sbom = join(scratch, `${name}.cdx.json`)
      writeFileSync(sbom, pythonSbom(locked, name, licenceOf))
      addSbomToWheel(python, join(dist, wheel), sbom)
      const { names, record } = readWheel(python, join(dist, wheel))
      problems.push(...wheelSbomProblems(wheel, names, record))
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return problems
}

/** A wheel's file names, METADATA and RECORD, read with the interpreter's `zipfile`. */
function readWheel(
  python: string,
  path: string,
): { names: string[]; metadata: string; record: string } {
  const script = [
    'import json, sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'names = z.namelist()',
    'meta = next(n for n in names if n.endswith(".dist-info/METADATA"))',
    'record = next(n for n in names if n.endswith(".dist-info/RECORD"))',
    'print(json.dumps({"names": names, "metadata": z.read(meta).decode(), "record": z.read(record).decode()}))',
  ].join('\n')
  const result = spawnSync(python, ['-c', script, path], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`cannot read ${path}: ${result.stderr}`)
  return JSON.parse(result.stdout)
}

const run = (command: string, args: string[], cwd: string) =>
  spawnSync(command, args, { cwd, stdio: 'inherit' }).status === 0

/**
 * Builds, inspects, installs and tests the Python wheels with the interpreter `python` (the
 * image's), in a temporary folder outside the tree, where pyright would find a second copy of each
 * package. Returns the failures, each naming its subject.
 */
export async function runPyPack(root: string, python: string, label: string): Promise<string[]> {
  const base = mkdtempSync(join(tmpdir(), `lugos-py-pack-${label}-`))
  try {
    return await packIn(root, python, label, base)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

async function packIn(root: string, python: string, label: string, base: string) {
  const failures: string[] = []
  const dist = join(base, 'dist')
  const venv = join(base, 'venv')
  mkdirSync(dist)
  const packages = await pythonPackageDirectories(root)
  const pin = JSON.parse(readFileSync(join(root, 'conformance/pin.json'), 'utf8')).commit as string
  const graph = parsePythonGraph(
    JSON.parse(readFileSync(join(root, 'dependency-graph.json'), 'utf8')),
  )
  for (const directory of packages) {
    const name = `lugos-${directory}`
    console.log(`py-pack: building ${name}`)
    const built = run(
      'uv',
      ['build', '--offline', '--wheel', '--package', name, '--out-dir', dist],
      join(root, 'python'),
    )
    if (!built) failures.push(`python/${directory}: uv build failed`)
  }
  const wheels = readdirSync(dist).filter((file) => file.endsWith('.whl'))
  for (const directory of packages) {
    const prefix = `lugos_${directory.replaceAll('-', '_')}-`
    const wheel = wheels.find((file) => file.startsWith(prefix))
    if (wheel === undefined) {
      failures.push(`python/${directory}: no wheel built`)
      continue
    }
    const { names, metadata } = readWheel(python, join(dist, wheel))
    failures.push(
      ...wheelProblems(
        wheel,
        `lugos.${directory.replaceAll('-', '_')}`,
        names,
        metadata,
        graph[`@lugos/${directory}`]?.python,
      ),
      ...wheelReferenceProblems(wheel, metadata, pin),
    )
  }
  failures.push(...(await addWheelSboms(root, python, dist)))
  if (failures.length > 0) return failures
  const installed =
    run('uv', ['venv', '--offline', '--python', python, venv], root) &&
    run(join(root, 'scripts', 'py-requirements.sh'), [venv, '--offline'], root) &&
    run(
      'uv',
      [
        ...['pip', 'install', '--offline', '--no-index', '--find-links', dist],
        ...['--python', join(venv, 'bin', 'python')],
        ...packages.map((directory) => `lugos-${directory}`),
      ],
      root,
    )
  if (!installed) return [`${venv}: the wheels did not install`]
  for (const directory of packages) {
    // The usage tests must import the installed wheel, never the source tree.
    const module = `lugos.${directory.replaceAll('-', '_')}`
    const found = spawnSync(
      join(venv, 'bin', 'python'),
      ['-c', `import ${module}; print(${module}.__file__)`],
      { cwd: join(root, 'python', directory), encoding: 'utf8' },
    )
    if (!found.stdout.startsWith(venv)) {
      failures.push(`python/${directory}: ${module} is not imported from the installed wheel`)
    }
  }
  for (const directory of packages) {
    const cwd = join(root, 'python', directory)
    if (!existsSync(join(cwd, 'tests', 'usage'))) continue
    console.log(`py-pack: python/${directory} usage tests against the installed wheels (${label})`)
    const passed = run(
      join(venv, 'bin', 'python'),
      ['-m', 'unittest', 'discover', '-s', 'tests/usage', '-t', '.'],
      cwd,
    )
    if (!passed) failures.push(`python/${directory}: the usage tests failed against the wheels`)
  }
  return failures
}
