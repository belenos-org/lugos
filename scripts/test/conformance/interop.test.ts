// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference's half of FR-LANG12 and FR-LANG24 (ADR 0018, sections 5 and 8): the `interop`
// stage reads the records another language's run writer put under `conformance/out/<language>/`,
// checks each against the reference's `record.json` and resumes it in TypeScript. With no run
// writer in a language it has nothing to read and passes; once a writer exists, a missing,
// different or unresumable record fails, naming the file. The trees here are planted.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkInterop } from '../../conformance/interop.ts'
import { type Language, writersOf } from '../../lib/interop.ts'

const root = join(import.meta.dirname, '../../..')
const RUNS = join(root, 'conformance/fixtures/runs')
const CASES = readdirSync(RUNS).sort()

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

/** An empty tree, with a run writer in `language` when asked. */
function tree(writer?: Language): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-'))
  trees.push(path)
  if (writer === 'python') {
    mkdirSync(join(path, 'python/testing/tests/conformance'), { recursive: true })
    writeFileSync(join(path, 'python/testing/tests/conformance/test_write_runs.py'), '')
  }
  if (writer === 'rust') {
    mkdirSync(join(path, 'rust/testing/tests'), { recursive: true })
    writeFileSync(join(path, 'rust/testing/tests/conformance_write_runs.rs'), '')
  }
  return path
}

/** Writes the reference's own records as `language`'s output, as a faithful writer would. */
function copyRecords(path: string, language: Language): string {
  const out = join(path, 'conformance/out', language, 'runs')
  for (const name of CASES) {
    mkdirSync(join(out, name), { recursive: true })
    cpSync(join(RUNS, name, 'record.json'), join(out, name, 'record.json'))
    try {
      cpSync(join(RUNS, name, 'conversation.json'), join(out, name, 'conversation.json'))
    } catch {}
  }
  return out
}

const check = (language: Language, path: string) =>
  checkInterop(language, { tree: path, fixtures: root })

describe('the interop stage', () => {
  it('FR-LANG12: given no Python and no Rust run writer and no records, when the interop stage reads conformance/out/, then it has nothing to read and passes for each language', async () => {
    const path = tree()
    for (const language of ['python', 'rust'] as const) {
      expect(writersOf(path, language)).toEqual([])
      expect(await check(language, path)).toEqual({ skipped: true, problems: [] })
    }
  })

  it('FR-LANG12: given a Python run writer whose records equal the reference record.json of every case, when the interop stage reads them, then the reference resumes each and its events and final records equal expected.jsonl and final-record.json', async () => {
    const path = tree('python')
    copyRecords(path, 'python')
    expect(await check('python', path)).toEqual({ skipped: false, problems: [] })
  })

  it('FR-LANG24: given a Rust run writer whose records equal the reference record.json of every case, when the interop stage reads them, then the reference resumes each and passes', async () => {
    const path = tree('rust')
    copyRecords(path, 'rust')
    expect(await check('rust', path)).toEqual({ skipped: false, problems: [] })
  })

  it('FR-LANG12: given a Python run writer that wrote nothing, then every case fails as missing', async () => {
    const path = tree('python')
    const { skipped, problems } = await check('python', path)
    expect(skipped).toBe(false)
    expect(problems).toEqual(
      CASES.map(
        (name) =>
          `conformance/out/python/runs/${name}/record.json: missing; the python run writer wrote no record for this case`,
      ),
    )
  })

  it('FR-LANG24: given a Rust record that differs from the reference, a missing conversation, an unparsable record and an extra case, then each fails naming its file, and the different record also fails its resumed record', async () => {
    const path = tree('rust')
    const out = copyRecords(path, 'rust')
    // Another fencing version in the unknown-outcome record: it still resumes, to another record.
    const unknown = join(out, 'unknown-outcome/record.json')
    const edited = readFileSync(unknown, 'utf8').replace('"version":0}', '"version":5}')
    expect(edited).not.toBe(readFileSync(unknown, 'utf8'))
    writeFileSync(unknown, edited)
    rmSync(join(out, 'conversation/conversation.json'))
    writeFileSync(join(out, 'elicitation/record.json'), '{"runId":')
    mkdirSync(join(out, 'planted-extra'))
    const { problems } = await check('rust', path)
    const base = 'conformance/out/rust/runs'
    expect(problems).toContain(
      `${base}/conversation/conversation.json: missing; the case has conformance/fixtures/runs/conversation/conversation.json`,
    )
    expect(
      problems.some((problem) => problem.startsWith(`${base}/elicitation/record.json: not JSON`)),
    ).toBe(true)
    expect(problems).toContain(
      `${base}/unknown-outcome/record.json: differs from conformance/fixtures/runs/unknown-outcome/record.json`,
    )
    expect(problems).toContain(
      `${base}/unknown-outcome/record.json: resumed by the reference, its record differs from conformance/fixtures/runs/unknown-outcome/final-record.json`,
    )
    expect(problems).toContain(`${base}/planted-extra: no such case in conformance/fixtures/runs`)
  })

  it('FR-LANG12: given records under conformance/out/python/ and no Python run writer, then they fail as stale', async () => {
    const path = tree()
    copyRecords(path, 'python')
    expect(await check('python', path)).toEqual({
      skipped: true,
      problems: [
        'conformance/out/python/runs: records with no python run writer in the tree; they are stale, rerun the interop stage',
      ],
    })
  })
})
