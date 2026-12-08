// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pin record (ADR 0020 §1): the SHA-256 at the pin commit of every covered file, by identity
// (ADR 0019 §2), and its `meta`, read from the blobs of that commit: the package sizes and targets,
// the number of API snapshots and of hash fixtures, the core's line count and the spec suite's
// counts. The containers have no git, so the host pipes `git cat-file --batch` here: `requestsFor`
// lists the object names to ask for, `captureRecord` writes a record from the answers and
// `verifyRecord` compares a record with them. Each identity is read at the layout of the commit:
// `packages/…` at the root before M17, `typescript/packages/…` after. Waves 1 and 2 are counted in
// every record; wave 3 (M18, ADR 0021 §2) when the commit holds a test file of one of its packages,
// which every commit after M15 does, and a record captured before M18 holds no wave 3.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { extractEntries } from '../conformance/extract.ts'
import { REPOSITORY, resolveReference } from './layout.ts'
import { WAVE_1, WAVE_2, WAVE_3 } from './parity.ts'
import { recordPath } from './pin.ts'
import { countCodeLines, isCountedSource } from './size.ts'

export type PinMeta = {
  readonly sizes: Readonly<Record<string, readonly [lines: number, target: number | null]>>
  readonly snapshots: number
  readonly hashFixtures: number
  readonly coreLines: number
  readonly suite: {
    readonly waves: Readonly<Record<string, { readonly each: number; readonly dynamic: number }>>
    readonly templateFiles: readonly string[]
  }
}
export type PinRecord = {
  readonly commit: string
  readonly files: Readonly<Record<string, string>>
  readonly meta: PinMeta
}
/** Where a commit's TypeScript tree is: at the root (before M17) or under `typescript/`. */
export type CommitLayout = 'root' | 'typescript'

/** The file of the size targets, read at the commit for the record's `meta`. */
const SIZE_FILE = 'scripts/lib/size.ts'
const WAVES: Readonly<Record<string, readonly string[]>> = {
  '1': WAVE_1,
  '2': WAVE_2,
  '3': WAVE_3,
}
/** The waves counted in every record, whether or not the commit holds their test files. */
const ALWAYS = new Set(['1', '2'])

/** The path of an identity in a commit of `layout`. */
export function pathAt(id: string, layout: CommitLayout): string {
  return layout === 'typescript'
    ? resolveReference(id, 'typescript', { python: 'python/api', rust: 'rust/api' })
    : resolveReference(id, '.', { python: 'api/python', rust: 'api/rust' })
}

const commitRequest = (commit: string) => `${commit}^{commit}`
const layoutRequest = (commit: string) => `${commit}:typescript/packages`

/**
 * The object names to ask `git cat-file --batch` for, one per line: the commit, the probe of its
 * layout, the size targets, then each identity at both layouts (once when they agree).
 */
export function requestsFor(commit: string, identities: readonly string[]): string[] {
  const paths = new Set<string>([SIZE_FILE])
  for (const id of identities) {
    paths.add(pathAt(id, 'root'))
    paths.add(pathAt(id, 'typescript'))
  }
  return [
    commitRequest(commit),
    layoutRequest(commit),
    ...[...paths].map((path) => `${commit}:${path}`),
  ]
}

/** The answers of `git cat-file --batch`, by request: the object's bytes, or null when missing. */
function parseBatch(output: Buffer, requests: readonly string[]): Map<string, Buffer | null> {
  const answers = new Map<string, Buffer | null>()
  let at = 0
  for (const request of requests) {
    const end = output.indexOf(0x0a, at)
    if (end === -1) {
      throw new Error(`pin-record: git cat-file --batch gave no answer for ${request}`)
    }
    const header = output.subarray(at, end).toString('utf8')
    at = end + 1
    if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
      answers.set(request, null)
      continue
    }
    const size = Number(/^[0-9a-f]+ \w+ (\d+)$/.exec(header)?.[1] ?? Number.NaN)
    if (!Number.isInteger(size) || at + size > output.length) {
      throw new Error(`pin-record: unreadable answer for ${request}: ${header}`)
    }
    answers.set(request, output.subarray(at, at + size))
    at += size + 1
  }
  return answers
}

/** The size targets a `scripts/lib/size.ts` source declares, by package directory. */
function sizeTargets(source: string): Record<string, number> {
  const block = /SIZE_TARGETS[^=]*=\s*\{([^}]*)\}/.exec(source)?.[1] ?? ''
  const targets: Record<string, number> = {}
  for (const match of block.matchAll(/^\s*'?([\w-]+)'?:\s*(\d+)/gm)) {
    targets[match[1] ?? ''] = Number(match[2])
  }
  return targets
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** The record's `meta`, from the blobs of the covered files and the size targets at the commit. */
function metaOf(blobs: ReadonlyMap<string, Buffer>, sizeSource: string): PinMeta {
  const targets = sizeTargets(sizeSource)
  const lines: Record<string, number> = {}
  const each: Record<string, number> = {}
  const dynamic: Record<string, number> = {}
  const templateFiles: string[] = []
  for (const [id, bytes] of [...blobs].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const source = /^packages\/([^/]+)\/src\/(.+)$/.exec(id)
    if (source?.[1] !== undefined && isCountedSource(source[2] ?? '')) {
      lines[source[1]] = (lines[source[1]] ?? 0) + countCodeLines(bytes.toString('utf8'))
    }
    const name = /^packages\/([^/]+)\/test\/.*\.test\.ts$/.exec(id)?.[1]
    if (name === undefined) continue
    const entries = extractEntries(bytes.toString('utf8')).entries
    each[name] = (each[name] ?? 0) + entries.filter((entry) => entry.kind === 'each').length
    dynamic[name] =
      (dynamic[name] ?? 0) + entries.filter((entry) => entry.kind === 'dynamic').length
    if (entries.some((entry) => entry.kind === 'template')) templateFiles.push(id)
  }
  const sum = (counts: Record<string, number>, names: readonly string[]) =>
    names.reduce((total, name) => total + (counts[name] ?? 0), 0)
  const ids = [...blobs.keys()]
  return {
    sizes: Object.fromEntries(
      Object.keys(lines)
        .sort()
        .map((name) => [name, [lines[name] ?? 0, targets[name] ?? null] as const]),
    ),
    snapshots: ids.filter((id) => /^api\/[^/]+\.d\.ts$/.test(id)).length,
    hashFixtures: ids.filter((id) => id.startsWith('scripts/test/fixtures/')).length,
    coreLines: lines.core ?? 0,
    suite: {
      waves: Object.fromEntries(
        Object.entries(WAVES)
          .filter(([wave, names]) => ALWAYS.has(wave) || names.some((name) => name in each))
          .map(([wave, names]) => [wave, { each: sum(each, names), dynamic: sum(dynamic, names) }]),
      ),
      templateFiles,
    },
  }
}

/** What a commit gives for `identities`: its layout, the blobs found and the problems. */
function readCommit(
  commit: string,
  identities: readonly string[],
  output: Buffer,
  layout?: CommitLayout,
): {
  layout: CommitLayout
  blobs: Map<string, Buffer>
  sizeSource: string
  problems: string[]
} {
  const answers = parseBatch(output, requestsFor(commit, identities))
  if (answers.get(commitRequest(commit)) == null) {
    return {
      layout: layout ?? 'root',
      blobs: new Map(),
      sizeSource: '',
      problems: [
        `pin ${commit}: not in the history (a shallow clone, or a squashed or rebased branch)`,
      ],
    }
  }
  const read = layout ?? (answers.get(layoutRequest(commit)) == null ? 'root' : 'typescript')
  const blobs = new Map<string, Buffer>()
  const problems: string[] = []
  for (const id of identities) {
    const path = pathAt(id, read)
    const bytes = answers.get(`${commit}:${path}`)
    if (bytes == null) problems.push(`${path} at ${commit}: missing`)
    else blobs.set(id, bytes)
  }
  const size = answers.get(`${commit}:${SIZE_FILE}`)
  if (size == null) problems.push(`${SIZE_FILE} at ${commit}: missing`)
  return { layout: read, blobs, sizeSource: size?.toString('utf8') ?? '', problems }
}

/** The record of `commit` for `identities`, from `git cat-file --batch` output; throws on a problem. */
export function captureRecord(
  commit: string,
  identities: readonly string[],
  output: Buffer,
): PinRecord {
  const { blobs, sizeSource, problems } = readCommit(commit, identities, output)
  if (problems.length > 0) throw new Error(`pin-record: ${problems.join('; ')}`)
  const sorted = [...identities].sort()
  return {
    commit,
    files: Object.fromEntries(sorted.map((id) => [id, sha256(blobs.get(id) ?? Buffer.alloc(0))])),
    meta: metaOf(blobs, sizeSource),
  }
}

/**
 * The problems of `record` against `git cat-file --batch` output for its commit, each naming the
 * path at the commit or the meta key; empty when every hash and the meta agree. `layout` forces
 * the layout the commit is read with (by default, its own).
 */
export function verifyRecord(record: PinRecord, output: Buffer, layout?: CommitLayout): string[] {
  const identities = Object.keys(record.files)
  let read: ReturnType<typeof readCommit>
  try {
    read = readCommit(record.commit, identities, output, layout)
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)]
  }
  const { blobs, sizeSource, problems } = read
  if (blobs.size === 0) return problems.length > 0 ? problems : ['pin-record: no file read']
  for (const [id, bytes] of blobs) {
    if (sha256(bytes) !== record.files[id]) {
      problems.push(
        `${pathAt(id, read.layout)} at ${record.commit}: its SHA-256 differs from the pin record`,
      )
    }
  }
  if (problems.length > 0) return problems
  const computed = metaOf(blobs, sizeSource)
  // A record captured before a wave was counted holds no entry for it: compare the waves it holds.
  const waves = Object.fromEntries(
    Object.entries(computed.suite.waves).filter(
      ([wave]) => ALWAYS.has(wave) || wave in record.meta.suite.waves,
    ),
  )
  const meta: PinMeta = { ...computed, suite: { ...computed.suite, waves } }
  for (const key of Object.keys(meta) as (keyof PinMeta)[]) {
    const recorded = JSON.stringify(record.meta[key])
    const read = JSON.stringify(meta[key])
    if (recorded !== read) {
      problems.push(
        `meta.${key} of the pin record of ${record.commit}: the record has ${recorded}, the blobs at ${record.commit} give ${read}`,
      )
    }
  }
  return problems
}

/**
 * The text of the record file of `commit`: the record under its `$comment`, formatted by the
 * workspace's Biome as `biome ci` expects it (short arrays on one line), so that a captured record
 * needs no `biome format --write` by hand (lugos-llp).
 */
export function recordText(commit: string, record: PinRecord): string {
  const content = {
    $comment: `The SHA-256 at ${commit} of every covered file and its meta, captured from git by scripts/pin-record.ts (ADR 0020 §1).`,
    ...record,
  }
  const biome = spawnSync(
    join(REPOSITORY, 'node_modules/.bin/biome'),
    ['format', `--stdin-file-path=${recordPath(commit)}`],
    { cwd: REPOSITORY, input: `${JSON.stringify(content, null, 2)}\n`, encoding: 'utf8' },
  )
  if (biome.status !== 0) {
    throw new Error(`pin-record: biome format failed (${biome.status}): ${biome.stderr}`)
  }
  return biome.stdout
}
