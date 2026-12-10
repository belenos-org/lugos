// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG16 (ADR 0018, section 8): each Python package's public API, as `pyright --createstub`
// writes it, filtered to the names of its `__all__`, in the committed python/api/<package>.pyi.
// A name's declaration is the top-level statement of the stub that defines it (with its
// decorators and, for an assignment, the docstring after it); a private name that no public name
// is cannot reach the snapshot. Runs in the uv image (py-check), which has pyright's interpreter.
// `checkPythonApi` runs the packages' `--createstub` processes at once, in a bounded pool (lugos-270).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { ApiDifference } from './api.ts'
import { SNAPSHOT_DIRECTORIES } from './layout.ts'
import { pooled } from './pool.ts'
import { importName, PYRIGHT, PYRIGHT_PROCESSES, runAsync } from './python-check.ts'
import { COPYRIGHT_HEADER, SPDX_HEADER } from './spdx.ts'

/** One top-level statement of a stub: its lines, and the name it defines, if any. */
type Statement = { name: string | null; lines: string[] }

const triple = (line: string) => (line.match(/"""/g) ?? []).length % 2 === 1

/** Splits a stub into top-level statements; decorators go with the statement they decorate. */
function statements(stub: string): Statement[] {
  const out: Statement[] = []
  let pending: string[] = []
  let inString = false
  for (const line of stub.split('\n')) {
    const top = !inString && line.length > 0 && !/^\s/.test(line)
    if (triple(line)) inString = !inString
    const last = out.at(-1)
    if (!top) {
      if (last && pending.length === 0) last.lines.push(line)
      continue
    }
    if (line.startsWith('@')) {
      pending.push(line)
      continue
    }
    if (line.startsWith('"""') && last && last.name !== null && pending.length === 0) {
      last.lines.push(line)
      continue
    }
    const name =
      line.match(/^(?:async\s+)?def\s+(\w+)/)?.[1] ??
      line.match(/^class\s+(\w+)/)?.[1] ??
      line.match(/^(\w+)\s*(?::|=)/)?.[1] ??
      null
    out.push({ name, lines: [...pending, line] })
    pending = []
  }
  return out.map(({ name, lines }) => {
    while (lines.at(-1)?.trim() === '') lines.pop()
    return { name, lines }
  })
}

/** The names of `__all__` in an `__init__` stub. */
function allOf(stub: string): string[] {
  const list = stub.match(/^__all__\s*=\s*\[([^\]]*)\]/m)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '')
}

/** Where each name the `__init__` stub imports comes from: a module path, relative or absolute. */
function importsOf(stub: string): Map<string, string> {
  const sources = new Map<string, string>()
  for (const match of stub.matchAll(/^from\s+(\S+)\s+import\s+(\([^)]*\)|.*)$/gm)) {
    for (const item of (match[2] ?? '').replace(/[()]/g, '').split(',')) {
      const [imported, alias] = item.trim().split(/\s+as\s+/)
      if (imported) sources.set(alias ?? imported, `${match[1]}:${imported}`)
    }
  }
  return sources
}

const stubEnv = (root: string) => ({
  ...process.env,
  PATH: [join(root, 'python', '.venv', 'bin'), process.env.PATH ?? ''].join(delimiter),
})

/** The `typings` folder `pyright --createstub` wrote into `folder`, or the error it failed with. */
function stubsOf(
  folder: string,
  module: string,
  result: { status: number | null; stdout: string; stderr: string },
): string {
  if (result.status !== 0) {
    rmSync(folder, { recursive: true, force: true })
    throw new Error(`pyright --createstub ${module} failed: ${result.stdout}${result.stderr}`)
  }
  return join(folder, 'typings')
}

/** Generates the stubs of `module` with pyright, in a temporary folder, and returns that folder. */
function createStubs(root: string, module: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'lugos-api-'))
  const result = spawnSync(process.execPath, [PYRIGHT, '--createstub', module], {
    cwd: folder,
    env: stubEnv(root),
    encoding: 'utf8',
  })
  return stubsOf(folder, module, result)
}

/** `createStubs` without blocking, so that several packages' stubs are written at once. */
async function createStubsAsync(root: string, module: string): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), 'lugos-api-'))
  const result = await runAsync(
    process.execPath,
    [PYRIGHT, '--createstub', module],
    folder,
    stubEnv(root),
  )
  return stubsOf(folder, module, result)
}

/** The API snapshot of the Python package in `python/<directory>`. */
export function pythonApi(root: string, directory: string): string {
  const module = importName(directory)
  return apiFromStubs(module, createStubs(root, module))
}

/** The API snapshot of `module` from the stubs in `typings`, which it then removes. */
function apiFromStubs(module: string, typings: string): string {
  try {
    const base = join(typings, ...module.split('.'))
    const read = (dotted: string) => {
      const path = join(typings, ...dotted.split('.'))
      return existsSync(`${path}.pyi`)
        ? readFileSync(`${path}.pyi`, 'utf8')
        : readFileSync(join(path, '__init__.pyi'), 'utf8')
    }
    const init = readFileSync(join(base, '__init__.pyi'), 'utf8')
    const sources = importsOf(init)
    const sections: string[] = []
    for (const name of allOf(init)) {
      const source = sources.get(name)
      let from = module
      let imported = name
      if (source !== undefined) {
        const [path = '', original = name] = source.split(':')
        const dots = path.match(/^\.*/)?.[0].length ?? 0
        from =
          dots === 0
            ? path
            : [...module.split('.').slice(0, module.split('.').length - dots + 1), path.slice(dots)]
                .filter(Boolean)
                .join('.')
        imported = original
      }
      const found = from.startsWith(`${module}.`) || from === module
      const declaration = found
        ? statements(read(from)).find((statement) => statement.name === imported)
        : undefined
      sections.push(
        declaration === undefined
          ? `# ${name}\nfrom ${from} import ${imported} as ${name}`
          : `# ${name} (${from})\n${declaration.lines.join('\n')}`,
      )
    }
    const header = `# ${module}: the declarations of __all__, from pyright --createstub (FR-LANG16).`
    return `${[COPYRIGHT_HEADER.replace('//', '#'), SPDX_HEADER.replace('//', '#'), header, '', sections.join('\n\n')].join('\n')}\n`
  } finally {
    rmSync(join(typings, '..'), { recursive: true, force: true })
  }
}

/** The Python package folders under `python/`: those with a `pyproject.toml`. */
function packagesOf(root: string): string[] {
  const base = join(root, 'python')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'pyproject.toml')))
    .map((entry) => entry.name)
    .sort()
}

/**
 * Compares each Python package's API with `python/api/<package>.pyi`, or rewrites the files when
 * `update` is set. Returns one difference per package that fails, sorted by package.
 */
export async function checkPythonApi(
  root: string,
  options: { update: boolean },
): Promise<ApiDifference[]> {
  const differences: ApiDifference[] = []
  const directory = join(root, SNAPSHOT_DIRECTORIES.python)
  const packages = packagesOf(root)
  if (options.update) mkdirSync(directory, { recursive: true })
  const apis = await pooled(
    packages.map((name) => async (): Promise<{ api: string } | { error: unknown }> => {
      const module = importName(name)
      try {
        return { api: apiFromStubs(module, await createStubsAsync(root, module)) }
      } catch (error) {
        return { error }
      }
    }),
    PYRIGHT_PROCESSES,
  )
  for (const [index, name] of packages.entries()) {
    const snapshot = `${SNAPSHOT_DIRECTORIES.python}/${name}.pyi`
    const result = apis[index] ?? { error: new Error(`no API for python/${name}`) }
    // The first package that failed, in the order of the sequential run.
    if ('error' in result) throw result.error
    const { api } = result
    if (options.update) {
      await writeFile(join(root, snapshot), api)
      continue
    }
    const committed = existsSync(join(root, snapshot))
      ? readFileSync(join(root, snapshot), 'utf8')
      : null
    if (committed === null) {
      differences.push({
        package: `python/${name}`,
        reason: `${snapshot} is missing: run with --update`,
      })
    } else if (committed.replace(/\r\n?/g, '\n') !== api) {
      differences.push({
        package: `python/${name}`,
        reason: `public API differs from ${snapshot}: review it, then run with --update`,
      })
    }
  }
  const files = existsSync(directory)
    ? readdirSync(directory).filter((f) => f.endsWith('.pyi'))
    : []
  for (const file of files.sort()) {
    const name = file.slice(0, -'.pyi'.length)
    if (packages.includes(name)) continue
    if (options.update) rmSync(join(directory, file))
    else
      differences.push({
        package: `python/${name}`,
        reason: `${SNAPSHOT_DIRECTORIES.python}/${file} has no package: run with --update`,
      })
  }
  return differences
}
