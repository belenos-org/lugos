// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference's reader of the data corpus (ADR 0023, Q5). Each run record a published release
// wrote, under `conformance/corpus/<release>/runs/<case>/`, is resumed by the current reference
// with that case's `resume.json` from `conformance/fixtures/runs/`, and must give the case's
// `expected.jsonl`, `final-record.json` and `final-conversation.json`: data written by that
// release resumes as data written today. Each sealed store, `sealed/store.json`, must open to its
// clear input, `sealed/input.json`. The corpus must hold a folder for every release of
// `scripts/lib/corpus.ts`, and no other.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunRecord } from '@lugos/core'
import { CORPUS, corpusEntries, RELEASES } from '../lib/corpus.ts'
import { canonicalize } from './canonical.ts'
import { type ConversationFile, type RunSetup, resumeRecord } from './runs.ts'
import { openStore, type SealedInput, type StoreFile } from './sealed.ts'

const FIXTURES = 'conformance/fixtures/runs'

/** Parses a JSON file of the tree, or gives the problem naming it. */
function parse<T>(tree: string, name: string): { value: T } | { problem: string } {
  try {
    return { value: JSON.parse(readFileSync(join(tree, name), 'utf8')) }
  } catch (error) {
    return { problem: `${name}: not JSON (${error instanceof Error ? error.message : error})` }
  }
}

/** The problems of one record of the corpus, resumed against its case's fixture. */
async function recordProblems(tree: string, folder: string, name: string): Promise<string[]> {
  const fixture = join(tree, FIXTURES, name)
  if (!existsSync(join(fixture, 'resume.json'))) {
    return [`${folder}: no such case in ${FIXTURES}`]
  }
  const text = (file: string) => readFileSync(join(fixture, file), 'utf8')
  const recordName = `${folder}/record.json`
  const record = parse<RunRecord>(tree, recordName)
  if ('problem' in record) return [record.problem]
  let conversation: ConversationFile | undefined
  if (existsSync(join(fixture, 'conversation.json'))) {
    const parsed = parse<ConversationFile>(tree, `${folder}/conversation.json`)
    if ('problem' in parsed) return [parsed.problem]
    conversation = parsed.value
  }
  const setup: RunSetup = JSON.parse(text('resume.json'))
  let resumed: Awaited<ReturnType<typeof resumeRecord>>
  try {
    resumed = await resumeRecord(setup, record.value, conversation)
  } catch (error) {
    return [`${recordName}: the reference could not resume it (${String(error)})`]
  }
  const problems: string[] = []
  const lines = resumed.lines.map((line) => `${line}\n`).join('')
  const expected = text('expected.jsonl')
  if (lines !== expected) {
    const at = lines.split('\n').findIndex((line, index) => line !== expected.split('\n')[index])
    problems.push(
      `${recordName}: resumed by the reference, its events differ from ${FIXTURES}/${name}/expected.jsonl from line ${at + 1}`,
    )
  }
  if (`${canonicalize(resumed.record)}\n` !== text('final-record.json')) {
    problems.push(
      `${recordName}: resumed by the reference, its record differs from ${FIXTURES}/${name}/final-record.json`,
    )
  }
  if (
    resumed.conversation !== undefined &&
    `${canonicalize(resumed.conversation)}\n` !== text('final-conversation.json')
  ) {
    problems.push(
      `${recordName}: resumed by the reference, its conversation differs from ${FIXTURES}/${name}/final-conversation.json`,
    )
  }
  return problems
}

/** The problems of one sealed store of the corpus, opened against its clear input. */
async function storeProblems(tree: string, folder: string): Promise<string[]> {
  const inputName = `${folder}/input.json`
  const storeName = `${folder}/store.json`
  const input = parse<SealedInput>(tree, inputName)
  if ('problem' in input) return [input.problem]
  const store = parse<StoreFile>(tree, storeName)
  if ('problem' in store) return [store.problem]
  try {
    const { problems } = await openStore(input.value, store.value, inputName)
    return problems.map((problem) => `${storeName}: ${problem}`)
  } catch (error) {
    return [`${storeName}: the reference could not open it (${String(error)})`]
  }
}

/**
 * The problems of the corpus of the tree at `tree`, each naming a file, and the files the
 * reference read without one.
 */
export async function checkCorpus(tree: string): Promise<{ problems: string[]; read: string[] }> {
  const entries = corpusEntries(tree)
  const problems: string[] = []
  const read: string[] = []
  for (const release of RELEASES) {
    if (!entries.some((entry) => entry.id === release.id)) {
      problems.push(
        `${CORPUS}/${release.id}: missing; the corpus keeps the data of every published release`,
      )
    }
  }
  for (const entry of entries) {
    const release = RELEASES.find((known) => known.id === entry.id)
    if (release === undefined) {
      problems.push(`${entry.folder}: no such release in scripts/lib/corpus.ts`)
      continue
    }
    if (entry.cases.length === 0) problems.push(`${entry.folder}/runs: no run record`)
    for (const name of entry.cases) {
      const folder = `${entry.folder}/runs/${name}`
      const found = await recordProblems(tree, folder, name)
      problems.push(...found)
      if (found.length === 0) read.push(`${folder}/record.json`)
    }
    if (release.sealed && !entry.sealed) {
      problems.push(`${entry.folder}/sealed/store.json: missing; ${release.id} has governance`)
    }
    if (entry.sealed) {
      const found = await storeProblems(tree, `${entry.folder}/sealed`)
      problems.push(...found)
      if (found.length === 0) read.push(`${entry.folder}/sealed/store.json`)
    }
  }
  return { problems, read }
}
