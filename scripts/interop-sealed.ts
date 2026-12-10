// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/interop-sealed.ts seal <reference|python|rust> | open <python|rust> | check
// The sealed-store interop of the `interop` stage (ADR 0021, section 3; FR-PRT15). Each party
// seals the approval store of `conformance/interop/sealed-store.json` (runs with their states,
// records with their inputs, answers, reasons and asks, with a tenant and without) under its test
// key with its own `encrypted`, into `conformance/out/<party>/sealed/store.json`: `seal` empties
// that folder first, then the reference seals in place, or the language's writer test seals
// (`tests/conformance/test_sealed_interop.py` of Python's governance package, with the test
// AES-GCM of its `tests/support`; `tests/conformance_sealed_interop.rs` of the Rust crate). Once
// every party has sealed, `open` has each language's writer open the other two parties' stores
// into `opened-<party>.json` beside its own. `check` has the reference open each language's
// store, and compares every opened record with the input as canonical JSON: sealed bytes differ
// by their random IVs, so only opened records are compared. A language with no writer in the tree
// is skipped while M18 is not in exit; once `docs/context/plan.md` puts M18 in exit or done, a
// missing writer is a problem, since both exist from T9 on. When the tree holds the media fixture
// `conformance/fixtures/media/sealed.json` (M21, ADR 0026 §5 and A5; FR-PMD12), each language's
// `seal` test also seals its clear records with its own `encrypted` under the fixture's key into
// `media.json` beside its approval store, and `check` has the reference open each to those
// records, with a line of its own (`MEDIA_SUCCESS`) after `SUCCESS`; the reference's own sealed
// media store is the fixture, which both languages open in their tests. Exits 1 on any problem,
// each naming a file and a record.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LANGUAGES, type Language, type Writer } from './lib/interop.ts'
import { waveStatuses } from './lib/parity.ts'

/** Who seals and opens: the reference and each language. */
export type Party = 'reference' | Language
export const PARTIES: readonly Party[] = ['reference', ...LANGUAGES]
/** The test key and the records every party seals, in clear. */
export const INPUT = 'conformance/interop/sealed-store.json'
/** The line `check` prints when every party opens the others' stores. */
export const SUCCESS =
  'interop-sealed: the reference, python and rust each open the approval stores the other two sealed, with equal records'
/** The sealed media store of the reference: its key, its clear records and what it never holds. */
export const MEDIA_INPUT = 'conformance/fixtures/media/sealed.json'
/** The line `check` prints when the reference opens every language's media store. */
export const MEDIA_SUCCESS =
  'interop-sealed: the reference opens the media stores python and rust sealed, with equal records'
/** Where a party's store and opened files go, relative to the root (git-ignored). */
export const sealedOf = (party: Party) => `conformance/out/${party}/sealed`

const PYTHON_WRITER = 'python/governance/tests/conformance/test_sealed_interop.py'
const RUST_WRITER = 'rust/governance/tests/conformance_sealed_interop.rs'
const WRITER_OF: Record<Language, string> = { python: PYTHON_WRITER, rust: RUST_WRITER }
/** The statuses in which every language's writer must be in the tree, as `check-parity` reads them. */
const ENFORCED = /^(?:in exit|done)\b/i
/** Each writer's test for each step. */
const TESTS = {
  seal: { python: 'test_seals_the_store', rust: 'seals_the_store' },
  open: { python: 'test_opens_the_other_stores', rust: 'opens_the_other_stores' },
} as const

/** The writer of `language` in the tree at `root`, if any, with the command of `step`. */
export function sealedWritersOf(root: string, language: Language, step: 'seal' | 'open') {
  const writers: Writer[] = []
  if (language === 'python' && existsSync(join(root, PYTHON_WRITER))) {
    writers.push({
      file: PYTHON_WRITER,
      cwd: 'python/governance',
      command: [
        join(root, 'python/.venv/bin/python'),
        ...['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'],
        ...['-p', 'test_sealed_interop.py', '-k', TESTS[step].python],
      ],
    })
  }
  if (language === 'rust' && existsSync(join(root, RUST_WRITER))) {
    writers.push({
      file: RUST_WRITER,
      cwd: '.',
      command: [
        ...['cargo', 'test', '--offline', '--locked', '--manifest-path', 'rust/Cargo.toml'],
        ...['-p', 'lugos-governance', '--test', 'conformance_sealed_interop'],
        ...[TESTS[step].rust, '--', '--exact'],
      ],
    })
  }
  return writers
}

/** The reference's half, loaded only where the built packages are needed. */
const reference = () => import('./conformance/sealed.ts')

const readJson = (tree: string, file: string) => JSON.parse(readFileSync(join(tree, file), 'utf8'))

/** Seals the input with the reference into `party`'s folder of the tree (a test plants others). */
export async function sealReference(tree: string, party: Party = 'reference'): Promise<void> {
  const { sealStore } = await reference()
  const { canonicalize } = await import('./conformance/canonical.ts')
  const store = await sealStore(readJson(tree, INPUT))
  mkdirSync(join(tree, sealedOf(party)), { recursive: true })
  writeFileSync(join(tree, sealedOf(party), 'store.json'), `${canonicalize(store)}\n`)
}

/** Seals the media fixture's clear records with the reference into `party`'s folder of the tree. */
export async function sealMediaReference(tree: string, party: Party): Promise<void> {
  const { sealMediaStore } = await import('./conformance/media/sealed.ts')
  const { canonicalize } = await import('./conformance/canonical.ts')
  const store = await sealMediaStore(readJson(tree, MEDIA_INPUT).clear)
  mkdirSync(join(tree, sealedOf(party)), { recursive: true })
  writeFileSync(join(tree, sealedOf(party), 'media.json'), `${canonicalize(store)}\n`)
}

/** `from`'s store, opened by the reference, as canonical text; throws on any problem. */
export async function openedText(tree: string, from: Party): Promise<string> {
  const { openStore } = await reference()
  const { canonicalize } = await import('./conformance/canonical.ts')
  const store = readJson(tree, `${sealedOf(from)}/store.json`)
  const { opened, problems } = await openStore(readJson(tree, INPUT), store, INPUT)
  if (problems.length > 0) throw new Error(problems.join('; '))
  return `${canonicalize(opened)}\n`
}

/** Parses a file of the tree, or gives the problem naming it. */
function parsed(tree: string, file: string): { value: unknown } | { problem: string } {
  try {
    return { value: readJson(tree, file) }
  } catch (error) {
    return { problem: `${file}: not JSON (${error instanceof Error ? error.message : error})` }
  }
}

/**
 * The problems of the tree's sealed stores and opened files: for each language with a writer, the
 * reference opens its store, and its opened file of each other party's store equals the input;
 * once the tree's plan puts M18 in exit or done, each missing writer, which is then not skipped.
 */
export async function checkSealed(
  tree: string,
): Promise<{ skipped: Language[]; problems: string[] }> {
  const { compareOpened, openStore } = await reference()
  const input = readJson(tree, INPUT)
  const skipped = LANGUAGES.filter(
    (language) => sealedWritersOf(tree, language, 'seal').length === 0,
  )
  const parties = PARTIES.filter((party) => party === 'reference' || !skipped.includes(party))
  const problems: string[] = []
  const plan = join(tree, 'docs/context/plan.md')
  const m18 = existsSync(plan) ? waveStatuses(readFileSync(plan, 'utf8')).m18 : null
  const enforced = m18 !== null && ENFORCED.test(m18)
  for (const language of LANGUAGES) {
    const folder = sealedOf(language)
    if (skipped.includes(language) && enforced) {
      const must = `M18 is in exit or done, so the ${language} writer must seal and open`
      problems.push(`${WRITER_OF[language]}: missing; ${must}`)
    }
    if (skipped.includes(language)) {
      if (existsSync(join(tree, folder))) {
        problems.push(`${folder}: files with no ${language} writer in the tree; they are stale`)
      }
      continue
    }
    const store = `${folder}/store.json`
    if (!existsSync(join(tree, store))) {
      problems.push(`${store}: missing; the ${language} writer sealed no store`)
    } else {
      const file = parsed(tree, store)
      if ('problem' in file) problems.push(file.problem)
      else {
        const opened = await openStore(input, file.value as never, INPUT)
        problems.push(...opened.problems.map((problem) => `${store}: ${problem}`))
      }
    }
    for (const from of parties.filter((party) => party !== language)) {
      const name = `${folder}/opened-${from}.json`
      if (!existsSync(join(tree, name))) {
        const whose = from === 'reference' ? "the reference's store" : `the ${from} store`
        problems.push(`${name}: missing; the ${language} writer did not open ${whose}`)
        continue
      }
      const file = parsed(tree, name)
      if ('problem' in file) problems.push(file.problem)
      else {
        const found = compareOpened(input, file.value as never, INPUT)
        problems.push(...found.map((problem) => `${name}: ${problem}`))
      }
    }
  }
  return { skipped: enforced ? [] : skipped, problems }
}

/**
 * The problems of the tree's sealed media stores (FR-PMD12): for each language with a writer, the
 * reference opens its `media.json` to the clear records of `MEDIA_INPUT`. A language with no
 * writer is `checkSealed`'s to report.
 */
export async function checkSealedMedia(tree: string): Promise<{ problems: string[] }> {
  const { openMediaStore } = await import('./conformance/media/sealed.ts')
  const fixture = readJson(tree, MEDIA_INPUT)
  const problems: string[] = []
  for (const language of LANGUAGES) {
    if (sealedWritersOf(tree, language, 'seal').length === 0) continue
    const store = `${sealedOf(language)}/media.json`
    if (!existsSync(join(tree, store))) {
      problems.push(`${store}: missing; the ${language} writer sealed no media store`)
      continue
    }
    const file = parsed(tree, store)
    if ('problem' in file) {
      problems.push(file.problem)
      continue
    }
    const opened = await openMediaStore(fixture, file.value as never, MEDIA_INPUT)
    problems.push(...opened.problems.map((problem) => `${store}: ${problem}`))
  }
  return { problems }
}

/** Runs each writer of `language` for `step`; the number that failed. */
function runWriters(root: string, language: Language, step: 'seal' | 'open'): number {
  const writers = sealedWritersOf(root, language, step)
  if (writers.length === 0) console.log(`interop-sealed: no ${language} writer in the tree yet`)
  let failures = 0
  for (const { file, cwd, command } of writers) {
    console.log(`interop-sealed: ${step} ${file}`)
    const [program = '', ...args] = command
    const result = spawnSync(program, args, { cwd: join(root, cwd), stdio: 'inherit' })
    if (result.status !== 0) {
      console.error(`interop-sealed: ${file} failed (exit ${result.status})`)
      failures++
    }
  }
  return failures
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..')
  const [step, name] = process.argv.slice(2)
  const party = PARTIES.find((known) => known === name)
  const language = LANGUAGES.find((known) => known === name)
  if (step === 'seal' && party !== undefined) {
    rmSync(join(root, sealedOf(party)), { recursive: true, force: true })
    if (party === 'reference') await sealReference(root)
    else process.exitCode = runWriters(root, party, 'seal') === 0 ? 0 : 1
  } else if (step === 'open' && language !== undefined) {
    process.exitCode = runWriters(root, language, 'open') === 0 ? 0 : 1
  } else if (step === 'check') {
    const { skipped, problems } = await checkSealed(root)
    for (const problem of problems) console.error(`interop-sealed: ${problem}`)
    for (const language of skipped) {
      console.log(`interop-sealed: no ${language} writer in the tree yet; nothing to open`)
    }
    if (problems.length === 0 && skipped.length === 0) console.log(SUCCESS)
    const media = existsSync(join(root, MEDIA_INPUT))
      ? await checkSealedMedia(root)
      : { problems: [] }
    for (const problem of media.problems) console.error(`interop-sealed: ${problem}`)
    if (
      existsSync(join(root, MEDIA_INPUT)) &&
      media.problems.length === 0 &&
      skipped.length === 0
    ) {
      console.log(MEDIA_SUCCESS)
    }
    process.exitCode = problems.length === 0 && media.problems.length === 0 ? 0 : 1
  } else {
    console.error('interop-sealed: seal <reference|python|rust>, open <python|rust> or check')
    process.exitCode = 2
  }
}
