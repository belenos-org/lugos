// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: LUGOS_CONFORMANCE_FROM=<python|rust> bun scripts/conformance/interop.ts — the reading
// half of the `interop` stage (ADR 0018, sections 5 and 8). Each record a language's run writer
// put under `conformance/out/<language>/runs/<case>/` must equal the reference's `record.json`
// canonically, and the reference resumes it with `resume.json` and must give `expected.jsonl`,
// `final-record.json` and `final-conversation.json`. A language with no run writer in the tree
// has nothing to read: the check passes, unless records are left there (stale). When
// `conformance/fixtures/media/runs/` exists, the two media cases of M21 (ADR 0026 §6; FR-PMD7),
// outside the closed list of `fixtures/runs/`, are read the same way from
// `conformance/out/<language>/media/<case>/` by `checkInteropMedia`, which `checkInterop` never
// calls, and print a line of their own. Exits 1 on any problem, each naming a file.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunRecord } from '@lugos/core'
import { LANGUAGES, type Language, outOf, writersOf } from '../lib/interop.ts'
import { canonicalize } from './canonical.ts'
import { type ConversationFile, type RunSetup, resumeRecord } from './runs.ts'

const FIXTURES = 'conformance/fixtures/runs'
/** The media cases in the run-fixture form (ADR 0026 §6), apart from the closed list of `FIXTURES`. */
export const MEDIA_FIXTURES = 'conformance/fixtures/media/runs'
/** Where a language's run writers put the media records, relative to the root. */
export const mediaOutOf = (language: Language) => `conformance/out/${language}/media`

/** Reads and parses a JSON file, or gives the problem naming it. */
function parse<T>(path: string, name: string): { value: T } | { problem: string } {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) }
  } catch (error) {
    return { problem: `${name}: not JSON (${error instanceof Error ? error.message : error})` }
  }
}

/**
 * The problems of `language`'s records in the tree at `tree`, against the run fixtures of the
 * tree at `fixtures`. `skipped` is true when the tree has no run writer in that language.
 */
export function checkInterop(
  language: Language,
  options: { readonly tree: string; readonly fixtures: string },
): Promise<{ skipped: boolean; problems: string[] }> {
  return checkCases(language, options, FIXTURES, outOf(language))
}

/**
 * The problems of `language`'s media records in the tree at `tree`, against the media cases of the
 * tree at `fixtures`, as `checkInterop` reads the run cases (FR-PMD7). `skipped` is true when the
 * tree has no run writer in that language.
 */
export function checkInteropMedia(
  language: Language,
  options: { readonly tree: string; readonly fixtures: string },
): Promise<{ skipped: boolean; problems: string[] }> {
  return checkCases(language, options, MEDIA_FIXTURES, mediaOutOf(language))
}

/** The problems of the records under `out` of the tree, against the cases of `fixtures`. */
async function checkCases(
  language: Language,
  options: { readonly tree: string; readonly fixtures: string },
  fixtures: string,
  out: string,
): Promise<{ skipped: boolean; problems: string[] }> {
  const outPath = join(options.tree, out)
  const present = existsSync(outPath) ? readdirSync(outPath).sort() : []
  if (writersOf(options.tree, language).length === 0) {
    const problems =
      present.length === 0
        ? []
        : [
            `${out}: records with no ${language} run writer in the tree; they are stale, rerun the interop stage`,
          ]
    return { skipped: true, problems }
  }
  const fixturesPath = join(options.fixtures, fixtures)
  const cases = readdirSync(fixturesPath).sort()
  const problems: string[] = []
  for (const name of present) {
    if (!cases.includes(name)) problems.push(`${out}/${name}: no such case in ${fixtures}`)
  }
  for (const name of cases) {
    const fixture = (file: string) => join(fixturesPath, name, file)
    const text = (file: string) => readFileSync(fixture(file), 'utf8')
    const recordName = `${out}/${name}/record.json`
    if (!existsSync(join(outPath, name, 'record.json'))) {
      problems.push(
        `${recordName}: missing; the ${language} run writer wrote no record for this case`,
      )
      continue
    }
    const record = parse<RunRecord>(join(outPath, name, 'record.json'), recordName)
    if ('problem' in record) {
      problems.push(record.problem)
      continue
    }
    if (`${canonicalize(record.value)}\n` !== text('record.json')) {
      problems.push(`${recordName}: differs from ${fixtures}/${name}/record.json`)
    }
    let conversation: ConversationFile | undefined
    if (existsSync(fixture('conversation.json'))) {
      const conversationName = `${out}/${name}/conversation.json`
      if (!existsSync(join(outPath, name, 'conversation.json'))) {
        problems.push(
          `${conversationName}: missing; the case has ${fixtures}/${name}/conversation.json`,
        )
        continue
      }
      const parsed = parse<ConversationFile>(
        join(outPath, name, 'conversation.json'),
        conversationName,
      )
      if ('problem' in parsed) {
        problems.push(parsed.problem)
        continue
      }
      conversation = parsed.value
      if (`${canonicalize(conversation)}\n` !== text('conversation.json')) {
        problems.push(`${conversationName}: differs from ${fixtures}/${name}/conversation.json`)
      }
    }
    const setup: RunSetup = JSON.parse(text('resume.json'))
    let resumed: Awaited<ReturnType<typeof resumeRecord>>
    try {
      resumed = await resumeRecord(setup, record.value, conversation)
    } catch (error) {
      problems.push(`${recordName}: the reference could not resume it (${String(error)})`)
      continue
    }
    const expected = text('expected.jsonl')
    const lines = resumed.lines.map((line) => `${line}\n`).join('')
    if (lines !== expected) {
      const index = lines.split('\n').findIndex((line, at) => line !== expected.split('\n')[at])
      problems.push(
        `${recordName}: resumed by the reference, its events differ from ${fixtures}/${name}/expected.jsonl from line ${index + 1}`,
      )
    }
    if (`${canonicalize(resumed.record)}\n` !== text('final-record.json')) {
      problems.push(
        `${recordName}: resumed by the reference, its record differs from ${fixtures}/${name}/final-record.json`,
      )
    }
    if (
      resumed.conversation !== undefined &&
      `${canonicalize(resumed.conversation)}\n` !== text('final-conversation.json')
    ) {
      problems.push(
        `${recordName}: resumed by the reference, its conversation differs from ${fixtures}/${name}/final-conversation.json`,
      )
    }
  }
  return { skipped: false, problems }
}

if (import.meta.main) {
  const from = LANGUAGES.find((known) => known === process.env.LUGOS_CONFORMANCE_FROM)
  if (from === undefined) {
    console.error(`interop: set LUGOS_CONFORMANCE_FROM to one of ${LANGUAGES.join(', ')}`)
    process.exit(2)
  }
  const root = join(import.meta.dirname, '../..')
  const options = { tree: root, fixtures: root }
  const { skipped, problems } = await checkInterop(from, options)
  for (const problem of problems) console.error(`interop: ${problem}`)
  if (skipped && problems.length === 0) {
    console.log(`interop: no ${from} run writer in the tree yet; nothing to resume`)
  } else if (problems.length === 0) {
    console.log(`interop: every ${from} record equals the reference's and resumes in it`)
  }
  const media = existsSync(join(root, MEDIA_FIXTURES))
    ? await checkInteropMedia(from, options)
    : { skipped: true, problems: [] }
  for (const problem of media.problems) console.error(`interop: ${problem}`)
  if (!media.skipped && media.problems.length === 0) {
    console.log(`interop: every ${from} media record equals the reference's and resumes in it`)
  }
  process.exitCode = problems.length === 0 && media.problems.length === 0 ? 0 : 1
}
