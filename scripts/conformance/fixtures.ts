// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The data of the cross-language suite under `conformance/` (ADR 0018, section 4): the pin, the
// spec suite and the fixtures (canonical JSON, seeded draws, wire types, event sequences, durable
// runs, the wave-2 fixtures of `wave2/`, the wave-3 fixtures of `wave3/`, the wave-4 fixtures of
// `wave4/`, M20's media records of `media.ts` and the port wave's media fixtures beside them,
// M21 T2, and the URL fixture of the Rust protocol ports, `urls.ts`, M22 T2, and the retry
// fixtures of `retries.ts`, `lugos-hkn` and `lugos-8d1`), as the reference
// generates them. `generate.ts` writes them or compares them. While the
// pin window is open, the spec suite stays the pin's (ADR 0020 §1).
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { seededRandom } from '@lugos/testing'
import { layoutOf, type Root } from '../lib/layout.ts'
import { eventFixtures } from './events.ts'
import { JCS_CASES } from './jcs.ts'
import { mediaFixtures, mediaPortFixtures } from './media.ts'
import { retryFixtures } from './retries.ts'
import { runFixtures } from './runs.ts'
import { SCENARIOS } from './scenarios/index.ts'
import { RUN_SCENARIOS } from './scenarios/runs.ts'
import { buildPinnedSuite } from './spec-suite.ts'
import { URLS, urlsDiskProblems, urlsFile } from './urls.ts'
import { WAVE2_ABSENT_OR_NULL, WAVE2_WIRE_TYPES, wave2Fixtures } from './wave2/index.ts'
import { wave3Fixtures, wave3Problems } from './wave3/index.ts'
import { wave4Fixtures, wave4Problems } from './wave4/index.ts'
import { checkAbsentOrNull, WIRE_TYPES, wireFixtures } from './wire.ts'

/** The reference commit the implementations follow (ADR 0018, section 4). */
export const PIN = '0cbacf6b'

/** The seed of `fixtures/seeded.json` (ADR 0018, section 3). */
const SEED = 1414

/** Directories under `conformance/` that the generator owns entirely: an extra file is stale. */
const OWNED_DIRECTORIES = ['conformance/fixtures']
/** Files the generator writes outside its owned directories. */
export const OWNED_FILES = ['conformance/pin.json', 'conformance/spec-suite.json']

/** Pretty JSON for files people read; the fixtures' values are canonical text inside it. */
export const jsonFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Every file the generator writes, by path relative to the repository root. */
export async function generateFiles(at: Root): Promise<Map<string, string>> {
  const { repository: root, typescript } = layoutOf(at)
  const files = new Map<string, string>()
  files.set('conformance/pin.json', jsonFile({ commit: PIN }))
  files.set('conformance/spec-suite.json', jsonFile(await buildPinnedSuite(at, PIN)))
  files.set('conformance/fixtures/jcs.json', jsonFile({ cases: JCS_CASES }))
  const random = seededRandom(SEED)
  const draws = Array.from({ length: 10_000 }, () => random.next())
  files.set('conformance/fixtures/seeded.json', jsonFile({ seed: SEED, draws }))
  const snapshots: Record<string, string> = {}
  for (const file of Object.keys(WIRE_TYPES)) {
    snapshots[file] = await readFile(join(typescript, 'api', file), 'utf8')
  }
  checkAbsentOrNull(snapshots)
  const wave2: Record<string, string> = {}
  for (const file of Object.keys(WAVE2_WIRE_TYPES)) {
    wave2[file] = await readFile(join(typescript, 'api', file), 'utf8')
  }
  checkAbsentOrNull(wave2, WAVE2_WIRE_TYPES, WAVE2_ABSENT_OR_NULL)
  for (const [name, wire] of await wireFixtures(typescript)) {
    files.set(`conformance/fixtures/wire/${name}`, jsonFile(wire))
  }
  const schema = JSON.parse(
    await readFile(join(root, 'conformance/schema/events.schema.json'), 'utf8'),
  )
  for (const [path, text] of await eventFixtures(SCENARIOS, PIN, schema)) files.set(path, text)
  const runSchema = JSON.parse(
    await readFile(join(root, 'conformance/schema/runs.schema.json'), 'utf8'),
  )
  for (const [path, text] of await runFixtures(RUN_SCENARIOS, PIN, runSchema)) files.set(path, text)
  for (const [path, text] of await retryFixtures(PIN, runSchema)) files.set(path, text)
  for (const [path, text] of await wave2Fixtures()) files.set(path, text)
  for (const [path, text] of await wave3Fixtures(root, PIN)) files.set(path, text)
  for (const [path, text] of await wave4Fixtures(root, PIN)) files.set(path, text)
  for (const [path, text] of await mediaFixtures()) files.set(path, text)
  for (const [path, text] of await mediaPortFixtures(root, PIN)) files.set(path, text)
  files.set(URLS, jsonFile(await urlsFile(PIN)))
  return files
}

async function listFiles(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(join(root, directory), { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort()
}

/** The problems `--check` reports: each names a file. Empty when `root` is up to date. */
export async function compareFiles(at: Root, files: Map<string, string>): Promise<string[]> {
  const root = layoutOf(at).repository
  const problems: string[] = []
  for (const [path, content] of files) {
    const current = await readFile(join(root, path), 'utf8').catch(() => undefined)
    if (current === undefined)
      problems.push(`${path}: missing; run bun scripts/conformance/generate.ts`)
    else if (current !== content) {
      problems.push(`${path}: stale, it differs from what the reference generates`)
    }
  }
  for (const directory of OWNED_DIRECTORIES) {
    const present = await listFiles(root, directory).catch(() => [])
    for (const path of present) {
      if (!files.has(path)) problems.push(`${path}: not generated by the reference; remove it`)
    }
  }
  // The envelopes on disk, opened through the reference's own `encrypted` (ADR 0021, section 3).
  problems.push(...(await wave3Problems(root)))
  // The wave-4 files on disk, judged again by the reference and the scenarios' checks (ADR 0024, section 7).
  problems.push(...(await wave4Problems(root)))
  // The URL fixture on disk, judged again case by case by the reference (ADR 0027 §5, FR-RPP5).
  problems.push(...(await urlsDiskProblems(root)))
  return problems
}

/** Writes `files` under `root`, after emptying the owned directories. */
export async function writeFiles(at: Root, files: Map<string, string>): Promise<void> {
  const root = layoutOf(at).repository
  for (const directory of OWNED_DIRECTORIES) {
    await rm(join(root, directory), { recursive: true, force: true })
  }
  for (const [path, content] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}
