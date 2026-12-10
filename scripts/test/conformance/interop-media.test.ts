// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The media half of the `interop` stage (FR-PMD7, ADR 0026 §6): the two media cases of
// `conformance/fixtures/media/runs/`, outside the closed list of `fixtures/runs/`, that each
// language's run writer also writes under `conformance/out/<language>/media/`. The reference
// checks each record against the case's `record.json` and resumes it to its `expected.jsonl` and
// `final-record.json`. The check is a function of its own, `checkInteropMedia`, which
// `checkInterop` never calls (its pinned test stays as it is); the stage's main calls it only when
// the media folder exists. The trees here are planted.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkInterop,
  checkInteropMedia,
  MEDIA_FIXTURES,
  mediaOutOf,
} from '../../conformance/interop.ts'
import { type Language, outOf } from '../../lib/interop.ts'

const root = join(import.meta.dirname, '../../..')
const RUNS = 'conformance/fixtures/runs'
const MEDIA = join(root, MEDIA_FIXTURES)
const CASES = readdirSync(MEDIA).sort()

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

const WRITERS: Record<Language, string> = {
  python: 'python/testing/tests/conformance/test_write_runs.py',
  rust: 'rust/testing/tests/conformance_write_runs.rs',
}

/** An empty tree, with a run writer in `language` when asked. */
function tree(writer?: Language): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-media-'))
  trees.push(path)
  if (writer !== undefined) {
    mkdirSync(join(path, WRITERS[writer], '..'), { recursive: true })
    writeFileSync(join(path, WRITERS[writer]), '')
  }
  return path
}

/** Writes the reference's media records as `language`'s output, as a faithful writer would. */
function copyMedia(path: string, language: Language): string {
  const out = join(path, mediaOutOf(language))
  for (const name of CASES) {
    mkdirSync(join(out, name), { recursive: true })
    cpSync(join(MEDIA, name, 'record.json'), join(out, name, 'record.json'))
  }
  return out
}

/** Rewrites the record of `name` under `out` with `change`. */
function corrupt(out: string, name: string, change: (record: Record<string, unknown>) => void) {
  const file = join(out, name, 'record.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  change(record)
  writeFileSync(file, `${JSON.stringify(record)}\n`)
}

const check = (language: Language, path: string) =>
  checkInteropMedia(language, { tree: path, fixtures: root })

/**
 * A tree holding a copy of the stage's scripts, the built packages, the run fixtures and the media
 * cases, a run writer in `language`, and the reference's records of both written as that
 * language's output.
 */
function stageTree(language: Language): string {
  const path = tree(language)
  for (const folder of ['scripts/conformance', 'scripts/lib']) {
    cpSync(join(root, folder), join(path, folder), { recursive: true })
  }
  for (const link of ['node_modules', 'packages']) symlinkSync(join(root, link), join(path, link))
  cpSync(join(root, RUNS), join(path, RUNS), { recursive: true })
  cpSync(join(root, RUNS), join(path, outOf(language)), { recursive: true })
  cpSync(MEDIA, join(path, MEDIA_FIXTURES), { recursive: true })
  copyMedia(path, language)
  return path
}

/** Runs the stage's reading half in the tree, as `scripts/ci-local.sh interop` does. */
function stage(path: string, language: Language) {
  const run = spawnSync(process.execPath, ['scripts/conformance/interop.ts'], {
    cwd: path,
    encoding: 'utf8',
    env: { ...process.env, LUGOS_CONFORMANCE_FROM: language },
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the media half of the interop stage', () => {
  it('FR-PMD7: given the media cases, when the reference lists them, then they are user-image and tool-content, each with the four files of a run fixture', () => {
    expect(CASES).toEqual(['tool-content', 'user-image'])
    for (const name of CASES) {
      expect(readdirSync(join(MEDIA, name)).sort()).toEqual([
        'expected.jsonl',
        'final-record.json',
        'record.json',
        'resume.json',
      ])
    }
  })

  it('FR-PMD7: given a Python and a Rust run writer whose media records equal the reference record.json of both cases, when the media check reads them, then the reference resumes each to expected.jsonl and final-record.json and passes', async () => {
    for (const language of ['python', 'rust'] as const) {
      const path = tree(language)
      copyMedia(path, language)
      expect(await check(language, path)).toEqual({ skipped: false, problems: [] })
    }
  })

  it('FR-PMD7: given a Rust run writer that wrote no media record, when the media check reads conformance/out/rust/media/, then both cases fail as missing', async () => {
    const path = tree('rust')
    expect(await check('rust', path)).toEqual({
      skipped: false,
      problems: CASES.map(
        (name) =>
          `conformance/out/rust/media/${name}/record.json: missing; the rust run writer wrote no record for this case`,
      ),
    })
  })

  it('FR-PMD7: given a Python user-image record whose image is image/jpeg, an unparsable tool-content record and an extra case, when the media check reads them, then each fails naming its file, and the different record also fails its resumed events and record', async () => {
    const path = tree('python')
    const out = copyMedia(path, 'python')
    corrupt(out, 'user-image', (record) => {
      const state = record.state as { messages: { content: { mediaType?: string }[] }[] }
      const image = state.messages[0]?.content[1]
      if (image?.mediaType !== 'image/png') throw new Error('the user image moved')
      image.mediaType = 'image/jpeg'
    })
    writeFileSync(join(out, 'tool-content/record.json'), '{"runId":')
    mkdirSync(join(out, 'planted-extra'))
    const { skipped, problems } = await check('python', path)
    const base = 'conformance/out/python/media'
    expect(skipped).toBe(false)
    expect(problems).toContain(`${base}/planted-extra: no such case in ${MEDIA_FIXTURES}`)
    expect(problems).toContain(
      `${base}/user-image/record.json: differs from ${MEDIA_FIXTURES}/user-image/record.json`,
    )
    expect(problems).toContain(
      `${base}/user-image/record.json: resumed by the reference, its record differs from ${MEDIA_FIXTURES}/user-image/final-record.json`,
    )
    expect(
      problems.some((problem) => problem.startsWith(`${base}/tool-content/record.json: not JSON`)),
    ).toBe(true)
  })

  it('FR-PMD7: given media records under conformance/out/python/media/ and no Python run writer, when the media check reads them, then they fail as stale', async () => {
    const path = tree()
    copyMedia(path, 'python')
    expect(await check('python', path)).toEqual({
      skipped: true,
      problems: [
        'conformance/out/python/media: records with no python run writer in the tree; they are stale, rerun the interop stage',
      ],
    })
    expect(await check('rust', path)).toEqual({ skipped: true, problems: [] })
  })

  it('FR-PMD7: given a Rust run writer that wrote the ten run records and a wrong media record, when checkInterop reads the tree, then it reads runs/ alone and passes, as its pinned test requires', async () => {
    const path = tree('rust')
    cpSync(join(root, RUNS), join(path, outOf('rust')), { recursive: true })
    const out = copyMedia(path, 'rust')
    corrupt(out, 'tool-content', (record) => {
      record.status = 'running'
    })
    expect(await checkInterop('rust', { tree: path, fixtures: root })).toEqual({
      skipped: false,
      problems: [],
    })
    expect((await check('rust', path)).problems).toContain(
      `conformance/out/rust/media/tool-content/record.json: differs from ${MEDIA_FIXTURES}/tool-content/record.json`,
    )
  })

  it('FR-PMD7: given a tree holding the media cases and a Rust writer whose tool-content record reads running instead of interrupted, when the stage reads it, then it exits 1 naming that record, where the faithful records pass with one line for the runs and one for the media', () => {
    const path = stageTree('rust')
    const faithful = stage(path, 'rust')
    expect([faithful.status, faithful.stdout.trim().split('\n')]).toEqual([
      0,
      [
        "interop: every rust record equals the reference's and resumes in it",
        "interop: every rust media record equals the reference's and resumes in it",
      ],
    ])

    corrupt(join(path, mediaOutOf('rust')), 'tool-content', (record) => {
      record.status = 'running'
    })
    const corrupted = stage(path, 'rust')
    expect(corrupted.status).toBe(1)
    expect(corrupted.stderr).toContain(
      `interop: ${mediaOutOf('rust')}/tool-content/record.json: differs from ${MEDIA_FIXTURES}/tool-content/record.json`,
    )
  }, 60_000)
})
