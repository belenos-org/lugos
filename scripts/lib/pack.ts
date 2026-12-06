// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The archives (ADR 0013, section 5): each package packed by `bun pm pack`, then read back and
// checked (FR-PK1, FR-PK2), so that what npm would install is what was tested. Nothing here
// publishes: pack.ts prints the publish commands for the maintainer.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { layoutOf, type Root } from './layout.ts'
import { parseLock, resolvedVersion, storeDirectories } from './sbom.ts'

export type Archive = {
  readonly name: string
  readonly version: string
  /** The archive's file name, in the output directory. */
  readonly file: string
  readonly sha256: string
}
export type ArchiveFault = { readonly package: string; readonly fault: string }
export type PackResult = { readonly archives: Archive[]; readonly faults: ArchiveFault[] }
/** Packs the package in `directory` into `destination`; returns the archive's path. */
export type Packer = (directory: string, destination: string) => string

/** What every archive holds besides its `exports` targets. */
const REQUIRED = [
  'package.json',
  'README.md',
  'LICENSE',
  'LICENSE.fr',
  'sbom.cdx.json',
  'dist/index.js',
  'dist/index.d.ts',
]
const LICENCE_FILES = ['LICENSE', 'LICENSE.fr'] as const
/** What each manifest's `files` names. */
const LISTED = ['dist', 'README.md', 'LICENSE', 'LICENSE.fr', 'sbom.cdx.json']
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/
const DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'devDependencies',
] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const octal = (block: Buffer, offset: number, length: number): number =>
  Number.parseInt(
    block
      .toString('latin1', offset, offset + length)
      .replace(/\0.*$/s, '')
      .trim() || '0',
    8,
  )

const text = (block: Buffer, offset: number, length: number): string =>
  block.toString('utf8', offset, offset + length).replace(/\0.*$/s, '')

/**
 * The regular files of a gzipped tar archive, by path without the leading `package/`. Reads
 * ustar names with their prefix and pax `path` records.
 */
export function readArchive(tgz: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(tgz)
  const files = new Map<string, Buffer>()
  let offset = 0
  let paxPath: string | null = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] ?? 0)
    const body = tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? null
      continue
    }
    const prefix = text(header, 345, 155)
    const name =
      paxPath ?? (prefix === '' ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`)
    paxPath = null
    if (type === '0' || type === '\0') files.set(name.replace(/^package\//, ''), Buffer.from(body))
  }
  return files
}

/** `bun pm pack`, which rewrites each `workspace:` range to the exact version. */
export const bunPack: Packer = (directory, destination) => {
  const bun = process.versions.bun === undefined ? 'bun' : process.execPath
  const result = spawnSync(
    bun,
    ['pm', 'pack', '--destination', destination, '--quiet', '--ignore-scripts'],
    { cwd: directory, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(`bun pm pack failed: ${(result.stderr || result.error?.message || '').trim()}`)
  }
  const file = result.stdout.trim().split('\n').pop() ?? ''
  return file.startsWith('/') ? file : join(destination, basename(file))
}

type Expected = {
  readonly version: string
  readonly licences: ReadonlyMap<string, Buffer>
}

/** Every exports target (`./dist/x.js`) of a manifest, without the leading `./`. */
const exportTargets = (exports: unknown): string[] => {
  if (typeof exports === 'string') return [exports.replace(/^\.\//, '')]
  if (!isRecord(exports)) return []
  return Object.values(exports).flatMap(exportTargets)
}

/** The faults of one archive's files (FR-PK1) and manifest (FR-PK2). */
export function verifyArchive(
  name: string,
  files: ReadonlyMap<string, Buffer>,
  expected: Expected,
): string[] {
  const faults: string[] = []
  const raw = files.get('package.json')
  const manifest: unknown = raw === undefined ? {} : JSON.parse(raw.toString('utf8'))
  const fields = isRecord(manifest) ? manifest : {}
  for (const path of [...new Set([...REQUIRED, ...exportTargets(fields.exports)])]) {
    if (!files.has(path)) faults.push(`${path} is missing from the archive`)
  }
  for (const [file, original] of expected.licences) {
    const copy = files.get(file)
    if (copy !== undefined && !copy.equals(original)) {
      faults.push(`${file} differs from the repository root's`)
    }
  }
  for (const path of files.keys()) {
    if (path.startsWith('src/')) faults.push(`${path} is a source file`)
    else if (path.endsWith('.tsbuildinfo')) faults.push(`${path} is a build-info file`)
    else if (TEST_FILE.test(path)) faults.push(`${path} is a test file`)
  }
  if (raw === undefined) return faults

  // Packers add LICENSE* files on their own; `files` must still list what the archive needs.
  const listed = Array.isArray(fields.files) ? fields.files : []
  for (const entry of LISTED) {
    if (!listed.includes(entry)) faults.push(`package.json: files does not list ${entry}`)
  }
  if (fields.name !== name) faults.push(`package.json: name is ${JSON.stringify(fields.name)}`)
  if (fields.version !== expected.version) {
    faults.push(
      `package.json: version is ${JSON.stringify(fields.version)}, expected "${expected.version}"`,
    )
  }
  if ('private' in fields) faults.push('package.json: "private" is set')
  for (const field of DEPENDENCY_FIELDS) {
    const ranges = fields[field]
    if (!isRecord(ranges)) continue
    for (const [dependency, range] of Object.entries(ranges)) {
      const internal = dependency.startsWith('@lugos/')
      if ((internal && range !== expected.version) || String(range).startsWith('workspace:')) {
        faults.push(
          `package.json: ${field}.${dependency} is ${JSON.stringify(range)}${internal ? `, expected "${expected.version}"` : ''}`,
        )
      }
    }
  }
  if (!isRecord(fields.publishConfig) || fields.publishConfig.access !== 'public') {
    faults.push('package.json: publishConfig.access is not "public"')
  }
  if (fields.license !== 'CECILL-C') faults.push('package.json: license is not "CECILL-C"')
  if (!Array.isArray(fields.keywords) || !fields.keywords.includes('lugos')) {
    faults.push('package.json: keywords must be a list holding "lugos"')
  }
  return faults
}

type Workspace = { readonly directory: string; readonly name: string; readonly version: string }

/** The packages under `root/packages`, sorted by directory. */
function workspaces(at: Root): Workspace[] {
  const root = layoutOf(at).typescript
  return readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(root, 'packages', entry.name, 'package.json')),
    )
    .map((entry) => entry.name)
    .sort()
    .map((directory) => {
      const manifest: unknown = JSON.parse(
        readFileSync(join(root, 'packages', directory, 'package.json'), 'utf8'),
      )
      const fields = isRecord(manifest) ? manifest : {}
      return { directory, name: String(fields.name), version: String(fields.version) }
    })
}

const sha256 = (content: Buffer): string => createHash('sha256').update(content).digest('hex')

/**
 * Packs every package of `root` into `out` (emptied first) and checks each archive. The group's
 * version is the first package's; every archive must carry it.
 */
export function packAll(options: { root: Root; out: string; packer?: Packer }): PackResult {
  const { out, packer = bunPack } = options
  const { repository, typescript: root } = layoutOf(options.root)
  const packages = workspaces(root)
  const version = packages[0]?.version ?? ''
  const licences = new Map(
    LICENCE_FILES.map((file) => [file, readFileSync(join(repository, file))]),
  )
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const archives: Archive[] = []
  const faults: ArchiveFault[] = []
  for (const { directory, name } of packages) {
    let path: string
    try {
      path = packer(join(root, 'packages', directory), out)
    } catch (error) {
      faults.push({ package: name, fault: error instanceof Error ? error.message : String(error) })
      continue
    }
    const content = readFileSync(path)
    archives.push({ name, version, file: basename(path), sha256: sha256(content) })
    for (const fault of verifyArchive(name, readArchive(content), { version, licences })) {
      faults.push({ package: name, fault })
    }
  }
  return { archives, faults }
}

/** The archives in publication order: every `@lugos/*` dependency first, then by name. */
export function publishOrder(archives: readonly Archive[], at: Root): Archive[] {
  const root = layoutOf(at).typescript
  const needs = new Map<string, Set<string>>()
  for (const { directory, name } of workspaces(root)) {
    const manifest: unknown = JSON.parse(
      readFileSync(join(root, 'packages', directory, 'package.json'), 'utf8'),
    )
    const fields = isRecord(manifest) ? manifest : {}
    const internal = [fields.dependencies, fields.peerDependencies].flatMap((ranges) =>
      isRecord(ranges)
        ? Object.keys(ranges).filter((dependency) => dependency.startsWith('@lugos/'))
        : [],
    )
    needs.set(name, new Set(internal))
  }
  const ordered: Archive[] = []
  const done = new Set<string>()
  const pending = [...archives].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  while (pending.length > 0) {
    const index = pending.findIndex((archive) =>
      [...(needs.get(archive.name) ?? [])].every((dependency) => done.has(dependency)),
    )
    if (index === -1) throw new Error('pack: the @lugos dependencies form a cycle')
    const [next] = pending.splice(index, 1)
    if (next === undefined) break
    ordered.push(next)
    done.add(next.name)
  }
  return ordered
}

/** `sha256sum` format, sorted by file name. */
export const sha256Sums = (archives: readonly Archive[]): string =>
  [...archives]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .map((archive) => `${archive.sha256}  ${archive.file}\n`)
    .join('')

/** The third-party packages a manifest needs at run time: `dependencies` and required peers. */
export function thirdPartyNeeds(manifest: unknown): string[] {
  const fields = isRecord(manifest) ? manifest : {}
  const meta = isRecord(fields.peerDependenciesMeta) ? fields.peerDependenciesMeta : {}
  const optional = (name: string) => {
    const entry = meta[name]
    return isRecord(entry) && entry.optional === true
  }
  const names = [
    ...Object.keys(isRecord(fields.dependencies) ? fields.dependencies : {}),
    ...Object.keys(isRecord(fields.peerDependencies) ? fields.peerDependencies : {}).filter(
      (name) => !optional(name),
    ),
  ]
  return [...new Set(names)].filter((name) => !name.startsWith('@lugos/')).sort()
}

/**
 * The scratch install (ADR 0013, section 5), as npm would lay it out: `target/node_modules/<name>`
 * is each archive extracted, and each third-party package an extracted manifest needs is a
 * relative link to its store directory under `root/node_modules/.bun/`, whose version bun.lock
 * gives. Bun's isolated install keeps those packages out of the root node_modules.
 */
export function installScratch(options: {
  root: Root
  out: string
  archives: readonly Archive[]
  target: string
}): void {
  const { out, archives, target } = options
  const root = layoutOf(options.root).repository
  const modules = join(target, 'node_modules')
  rmSync(target, { recursive: true, force: true })
  mkdirSync(modules, { recursive: true })
  writeFileSync(
    join(target, 'package.json'),
    `${JSON.stringify({ name: 'lugos-pack-scratch', private: true, type: 'module' }, null, 2)}\n`,
  )
  const lock = parseLock(readFileSync(join(root, 'bun.lock'), 'utf8'))
  const links = new Map<string, string>()
  for (const archive of archives) {
    const files = readArchive(readFileSync(join(out, archive.file)))
    for (const [path, content] of files) {
      const destination = join(modules, archive.name, path)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, content)
    }
    const manifest: unknown = JSON.parse(files.get('package.json')?.toString('utf8') ?? '{}')
    for (const dependency of thirdPartyNeeds(manifest)) {
      const version = resolvedVersion(lock, archive.name, dependency)
      const stores = storeDirectories(root, dependency, version)
      if (stores.length !== 1) {
        throw new Error(
          `pack: ${archive.name}: ${dependency}@${version} has ${stores.length} store directories under node_modules/.bun, expected 1`,
        )
      }
      const store = stores[0] ?? ''
      const linked = links.get(dependency)
      if (linked !== undefined && linked !== store) {
        throw new Error(`pack: ${archive.name}: ${dependency} is needed at two versions`)
      }
      if (linked !== undefined) continue
      links.set(dependency, store)
      const link = join(modules, dependency)
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(relative(dirname(link), store), link, 'dir')
    }
  }
}
