// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The spec suite (ADR 0018, section 4): every reference test file at the pin, with its SHA-256 and
// its title entries in source order. Each dynamic site is followed by one `contract` entry per case
// of each contract suite it runs, named by calling the factory of `@lugos/testing/contracts`; no
// case runs. The header holds the entry counts per package and the plain-text counts of the same
// files, and the build fails when they differ.
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import * as contracts from '@lugos/testing/contracts'
import { layoutOf, type Root } from '../lib/layout.ts'
import { readPinRecord, readWindow } from '../lib/pin.ts'
import {
  type ContractCall,
  extractEntries,
  type PlainCounts,
  plainTextCounts,
  type TitleEntry,
} from './extract.ts'

export type SpecFile = {
  readonly path: string
  readonly sha256: string
  readonly entries: readonly TitleEntry[]
}
export type PackageCounts = {
  readonly files: number
  readonly plain: number
  readonly each: number
  readonly template: number
  readonly dynamic: number
  readonly contract: number
  readonly plainText: PlainCounts
}
export type SpecSuite = {
  readonly pin: string
  readonly counts: Readonly<Record<string, PackageCounts>>
  readonly files: readonly SpecFile[]
}
/**
 * Replaceable readers, so that a test can plant a disagreement; and, while the pin window is open,
 * the test files to leave out and those whose committed entry is kept (ADR 0020 §1).
 */
export type SpecSuiteOptions = {
  readonly plainTextCounts?: (source: string) => PlainCounts
  readonly skip?: ReadonlySet<string>
  readonly kept?: ReadonlyMap<string, SpecFile>
}

const fail = (): never => {
  throw new Error('a contract case ran while the spec suite was extracted')
}
type Cases = readonly { readonly name: string }[]
/** The contract factories a dynamic site may run, each called with stores that are never made. */
const FACTORIES: Readonly<Record<string, (keys: readonly string[] | null) => Cases>> = {
  modelPortContract: () => contracts.modelPortContract(fail),
  runStoreContract: () => contracts.runStoreContract(fail),
  conversationStoreContract: () => contracts.conversationStoreContract(fail),
  approvalStoreContract: () => contracts.approvalStoreContract(fail),
  vectorPortContract: () => contracts.vectorPortContract(fail),
  promptSourceContract: () => contracts.promptSourceContract(fail),
  recordStorageContract: () => contracts.recordStorageContract(fail),
  runHandleContract: () => contracts.runHandleContract(fail),
  runStoreLifecycleContract: () => contracts.runStoreLifecycleContract(fail),
  approvalStoreLifecycleContract: () => contracts.approvalStoreLifecycleContract(fail),
  conversationStoreLifecycleContract: () => contracts.conversationStoreLifecycleContract(fail),
  opaqueFieldContract: (keys) =>
    contracts.opaqueFieldContract({
      ...(keys?.includes('runs') ? { runs: fail } : {}),
      ...(keys?.includes('approvals') ? { approvals: fail } : {}),
    }),
}

function contractEntries(path: string, calls: readonly ContractCall[]): TitleEntry[] {
  return calls.flatMap(({ contract, keys }) => {
    const factory = FACTORIES[contract]
    if (factory === undefined) {
      throw new Error(`${path}: a dynamic site runs ${contract}, which is not a known contract`)
    }
    return factory(keys).map(
      ({ name }): TitleEntry => ({ kind: 'contract', contract, title: name }),
    )
  })
}

/** Every `packages/*\/test/**\/*.test.ts` file under `root`, sorted. */
async function testFiles(root: string): Promise<string[]> {
  const packages = await readdir(join(root, 'packages'), { withFileTypes: true })
  const paths: string[] = []
  for (const entry of packages.filter((item) => item.isDirectory())) {
    const directory = join(root, 'packages', entry.name, 'test')
    const files = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => [])
    for (const file of files) {
      if (file.isFile() && file.name.endsWith('.test.ts')) {
        paths.push(relative(root, join(file.parentPath, file.name)))
      }
    }
  }
  return paths.sort()
}

const zero = (): { -readonly [K in keyof PackageCounts]: PackageCounts[K] } => ({
  files: 0,
  plain: 0,
  each: 0,
  template: 0,
  dynamic: 0,
  contract: 0,
  plainText: { each: 0, template: 0, dynamic: 0 },
})

/** Reads the reference's test files under `root` into the spec suite of `pin`. */
export async function buildSpecSuite(
  at: Root,
  pin: string,
  options: SpecSuiteOptions = {},
): Promise<SpecSuite> {
  const root = layoutOf(at).typescript
  const countPlainText = options.plainTextCounts ?? plainTextCounts
  const files: SpecFile[] = []
  const counts: Record<string, ReturnType<typeof zero>> = {}
  for (const path of await testFiles(root)) {
    if (options.skip?.has(path)) continue
    const kept = options.kept?.get(path)
    let file: SpecFile
    let plain: PlainCounts
    if (kept === undefined) {
      const bytes = await readFile(join(root, path))
      const source = bytes.toString('utf8')
      const extraction = extractEntries(source)
      const entries = extraction.entries.flatMap((entry, index) => [
        entry,
        ...contractEntries(path, extraction.contracts.get(index) ?? []),
      ])
      file = { path, sha256: createHash('sha256').update(bytes).digest('hex'), entries }
      plain = countPlainText(source)
    } else {
      // The file at the pin, whose plain text agreed with its entries when they were written.
      const kinds = (kind: TitleEntry['kind']) =>
        kept.entries.filter((entry) => entry.kind === kind).length
      file = kept
      plain = { each: kinds('each'), template: kinds('template'), dynamic: kinds('dynamic') }
    }
    files.push(file)
    const name = path.split('/')[1] ?? ''
    const sum = counts[name] ?? zero()
    counts[name] = sum
    sum.files += 1
    for (const entry of file.entries) sum[entry.kind] += 1
    sum.plainText = {
      each: sum.plainText.each + plain.each,
      template: sum.plainText.template + plain.template,
      dynamic: sum.plainText.dynamic + plain.dynamic,
    }
  }
  const differing = Object.entries(counts).flatMap(([name, sum]) =>
    (['each', 'template', 'dynamic'] as const)
      .filter((kind) => sum[kind] !== sum.plainText[kind])
      .map(
        (kind) =>
          `packages/${name}: ${sum[kind]} ${kind} entries, but the plain text counts ${sum.plainText[kind]}`,
      ),
  )
  if (differing.length > 0) throw new Error(`spec suite: ${differing.join('; ')}`)
  return { pin, counts, files }
}

/**
 * The spec suite of `pin` as the pin is (ADR 0020 §1): while the pin window is open, a test file
 * the window lists as new is left out, and one it lists as changed keeps its entry of the
 * committed `conformance/spec-suite.json`, whose hash must be the pin record's. A test file new
 * since the pin that the window does not list fails it, named.
 */
export async function buildPinnedSuite(at: Root, pin: string): Promise<SpecSuite> {
  const layout = layoutOf(at)
  const record = readPinRecord(layout, pin)
  const window = readWindow(layout)
  const skip = new Set<string>()
  const kept = new Map<string, SpecFile>()
  const unlisted: string[] = []
  let committed: SpecSuite | undefined
  for (const path of await testFiles(layout.typescript)) {
    const listed = path in window
    if (!(path in record.files)) {
      if (listed) skip.add(path)
      else unlisted.push(path)
      continue
    }
    if (!listed) continue
    committed ??= JSON.parse(
      await readFile(join(layout.repository, 'conformance/spec-suite.json'), 'utf8'),
    ) as SpecSuite
    const entry = committed.files.find((file) => file.path === path)
    if (entry === undefined || entry.sha256 !== record.files[path]) {
      throw new Error(
        `${path}: listed in conformance/unpinned.json, but conformance/spec-suite.json has no entry with its hash at the pin ${pin}`,
      )
    }
    kept.set(path, entry)
  }
  if (unlisted.length > 0) {
    throw new Error(
      unlisted
        .map(
          (path) =>
            `${path}: a test file new since the pin ${pin}, and conformance/unpinned.json does not list it`,
        )
        .join('; '),
    )
  }
  return buildSpecSuite(at, pin, { skip, kept })
}
