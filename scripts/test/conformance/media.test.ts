// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M20 T5 (ADR 0025 §8). FR-MED14: the reference writes the two media records,
// `conformance/fixtures/media/{user-image,tool-content}.json`, durable runs interrupted for
// approval whose state stays version 1, and resumes each with the image and the tool content
// byte-equal. FR-MED15: the data corpus is byte-unchanged since M20's base and the reference still
// resumes and opens all of it (the `interop` stage runs the Python and Rust readers on it). The
// two documents say what reads a media record (FR-MED16's readers: `m20-python.check.ts` and
// `m20-rust.check.ts`).
// FR-MED15 bounded in M21 T1 (ADR 0026 §7, FR-PMD1; decisions, 10 Dec, "Maintainer: M21
// approved"): every file of M20's base stays unchanged and every record of the base is read, the
// base's records a subset of those read, so that a new release directory (ADR 0023 Q5) passes.
// The documents test amended in M21 T13 (ADR 0026 §7, FR-PMD21; decisions, 10 Dec, "Maintainer:
// M21 approved"): the media bullet and the `versioning.md` sentence name Python 0.1.0 and Rust
// 0.1.1 as refusing a media record and the repository's code of the three languages as reading it.
// This file is new after the pin `311895a3`.
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { RunRecord } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../conformance/canonical.ts'
import { checkCorpus } from '../../conformance/corpus.ts'
import { MEDIA_CASES, mediaFixtures, PNG } from '../../conformance/media.ts'
import { resumeRecord } from '../../conformance/runs.ts'
import { readCompatibility } from '../../lib/compatibility.ts'

const root = join(import.meta.dirname, '../../..')
const MEDIA = 'conformance/fixtures/media'

/** Width and height of a PNG, read from its IHDR chunk, or undefined for other bytes. */
function pngSize(base64: string): { width: number; height: number } | undefined {
  const bytes = Buffer.from(base64, 'base64')
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (!bytes.subarray(0, 8).equals(signature)) return undefined
  if (bytes.subarray(12, 16).toString('latin1') !== 'IHDR') return undefined
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('the media records (M20 T5)', () => {
  it('FR-MED14: given a durable run with an inline image in its input and one whose tool returns tool content, each interrupted for approval, when the reference generates the conformance fixtures, then it writes conformance/fixtures/media/user-image.json and tool-content.json, version-1 records holding a real 1×1 PNG, that it resumes with the image and the tool content byte-equal', async () => {
    expect(pngSize(PNG.data)).toEqual({ width: 1, height: 1 })
    const files = await mediaFixtures()
    expect([...files.keys()].sort()).toEqual([
      `${MEDIA}/tool-content.json`,
      `${MEDIA}/user-image.json`,
    ])
    for (const [path, text] of files) {
      expect(readFileSync(join(root, path), 'utf8')).toBe(text)
    }

    const image: RunRecord = JSON.parse(files.get(`${MEDIA}/user-image.json`) ?? 'null')
    expect(image.status).toBe('interrupted')
    expect(image.state.version).toBe(1)
    const input = [{ type: 'text', text: 'Publish this chart.' }, PNG]
    expect(canonicalize(image.state.messages[0]?.content)).toBe(canonicalize(input))
    const resumedImage = await resumeRecord(MEDIA_CASES['user-image'], image)
    expect(resumedImage.record.status).toBe('ended')
    expect(canonicalize(resumedImage.record.state.messages[0]?.content)).toBe(canonicalize(input))

    const content: RunRecord = JSON.parse(files.get(`${MEDIA}/tool-content.json`) ?? 'null')
    expect(content.status).toBe('interrupted')
    expect(content.state.version).toBe(1)
    const snap = { callId: 'c1', kind: 'content', name: 'snap', output: 'chart', content: [PNG] }
    expect(content.state.toolResults).toEqual([snap])
    expect(canonicalize(content.state.toolResults[0]?.content)).toBe(canonicalize([PNG]))
    const resumedContent = await resumeRecord(MEDIA_CASES['tool-content'], content)
    expect(resumedContent.record.status).toBe('ended')
    const tool = resumedContent.record.state.messages.find((message) => message.role === 'tool')
    const result = tool?.role === 'tool' ? tool.content[0] : undefined
    expect(result).toMatchObject({ callId: 'c1', kind: 'content', output: 'chart' })
    expect(canonicalize(result?.content)).toBe(canonicalize([PNG]))
  })
})

/** M20's base: the SHA-256 of every tracked file under `conformance/corpus/` at `b4e3018d`. */
const BASE: { readonly files: Readonly<Record<string, string>> } = JSON.parse(
  readFileSync(join(root, 'scripts/test/fixtures/m20-base-b4e3018d.json'), 'utf8'),
)

/** The SHA-256 of every file under `conformance/corpus/` of `tree`. */
function corpusFiles(tree: string): Record<string, string> {
  const current: Record<string, string> = {}
  const corpus = join(tree, 'conformance/corpus')
  for (const entry of readdirSync(corpus, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = relative(tree, join(entry.parentPath, entry.name))
    current[path] = createHash('sha256')
      .update(readFileSync(join(tree, path)))
      .digest('hex')
  }
  return current
}

/** The release directory of a corpus path (`conformance/corpus/<release>/`). */
const releaseOf = (path: string) => /^conformance\/corpus\/[^/]+\//.exec(path)?.[0] ?? ''

/**
 * The problems of a corpus against M20's base, each named: a file of the base that differs or is
 * gone, a new file in one of the base's release directories, a record of the base the reference
 * did not read. A new release directory, and the records read in it, pass.
 */
function corpusChanges(
  current: Readonly<Record<string, string>>,
  read: readonly string[],
): string[] {
  const base = Object.fromEntries(
    Object.entries(BASE.files).filter(([path]) => path.startsWith('conformance/corpus/')),
  )
  const releases = new Set(Object.keys(base).map(releaseOf))
  const problems: string[] = []
  for (const path of [...new Set([...Object.keys(base), ...Object.keys(current)])].sort()) {
    const before = base[path]
    const now = current[path]
    if (before === now) continue
    if (before === undefined && !releases.has(releaseOf(path))) continue
    const what =
      before === undefined ? 'new since' : now === undefined ? 'removed since' : 'differs from'
    problems.push(`${path}: ${what} M20's base b4e3018d`)
  }
  for (const record of Object.keys(base)
    .filter((path) => RECORDS.test(path))
    .sort()) {
    if (!read.includes(record)) problems.push(`${record}: a record of M20's base, not read`)
  }
  return problems
}

/** A run record or a sealed store of the corpus. */
const RECORDS = /^conformance\/corpus\/[^/]+\/(?:runs\/[^/]+\/record|sealed\/store)\.json$/

describe('the data corpus through M20 (T5)', () => {
  it('FR-MED15: given the corpus typescript-0.9.0, python-0.1.0 and rust-0.1.1, when the reference reads it as the interop stage does, then every record resumes and every store opens as before, every file of M20’s base is byte-unchanged and every base record is read; a new release directory passes (bounded in M21 T1, ADR 0026 §7)', async () => {
    const { problems, read } = await checkCorpus(root)
    expect(problems).toEqual([])
    const records = Object.keys(BASE.files).filter((path) => RECORDS.test(path))
    expect(records.length).toBeGreaterThan(0)
    expect(read).toEqual(expect.arrayContaining(records))
    expect(corpusChanges(corpusFiles(root), read)).toEqual([])

    // Planted: one byte of a Python 0.1.0 record changed, in a copy of the tree.
    const tree = mkdtempSync(join(tmpdir(), 'lugos-m20-corpus-'))
    try {
      for (const path of ['conformance/corpus', 'conformance/fixtures/runs']) {
        cpSync(join(root, path), join(tree, path), { recursive: true })
      }
      const record = 'conformance/corpus/python-0.1.0/runs/approval-approved/record.json'
      const text = readFileSync(join(tree, record), 'utf8')
      writeFileSync(join(tree, record), text.replace('"Publish my draft."', '"Publish my drafts."'))
      expect(corpusChanges(corpusFiles(tree), read)).toEqual([
        `${record}: differs from M20's base b4e3018d`,
      ])
      expect((await checkCorpus(tree)).problems).toContain(
        `${record}: resumed by the reference, its record differs from conformance/fixtures/runs/approval-approved/final-record.json`,
      )
    } finally {
      rmSync(tree, { recursive: true, force: true })
    }
  })

  it('FR-PMD1: given the corpus of M20’s base and a planted new corpus directory python-0.2.0/ holding a run record, when FR-MED15 as bounded in M21 T1 reads them, then the new directory passes, its record read beside every base record, and a new file in a base release directory or a base record not read fails', async () => {
    const { read } = await checkCorpus(root)
    const records = Object.keys(BASE.files).filter((path) => RECORDS.test(path))
    // Planted: a new release directory python-0.2.0 holding a run record, read beside every base
    // record, passes; a changed base record, a new file in a base release directory and a base
    // record not read fail.
    const added = 'conformance/corpus/python-0.2.0/runs/approval-approved/record.json'
    const grown = {
      ...corpusFiles(root),
      [added]: '0',
      'conformance/corpus/python-0.2.0/release.json': '1',
    }
    expect(corpusChanges(grown, [...read, added])).toEqual([])
    const [first = ''] = records.sort()
    expect(
      corpusChanges(
        { ...grown, [first]: '9', 'conformance/corpus/rust-0.1.1/new.json': '2' },
        read.filter((path) => path !== first),
      ),
    ).toEqual([
      `${first}: differs from M20's base b4e3018d`,
      "conformance/corpus/rust-0.1.1/new.json: new since M20's base b4e3018d",
      `${first}: a record of M20's base, not read`,
    ])
  })
})

describe('the documents name what reads a media record (M20 T5, amended in M21 T13)', () => {
  it('docs/compatibility.md, as the generator writes it, and docs/versioning.md say that Python 0.1.0 and Rust 0.1.1 refuse a record with media or tool content, that the repository’s code of the three languages reads it, and that an earlier TypeScript release is not promised to read it', async () => {
    const matrix = await readCompatibility(root)
    expect(matrix).toContain(
      "- **Images, files and tool content:** Python 0.1.0 and Rust 0.1.1 refuse a run record that holds an image part, a file part or tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), without resuming it; the repository's code reads it in the three languages ([ADR 0026](decisions/0026-media-ports-python-rust.md)), which `py-check`, `rs-check` and the `interop` stage test at every commit with the records of `conformance/fixtures/media/`.",
    )
    expect(readFileSync(join(root, 'docs/compatibility.md'), 'utf8')).toBe(matrix)
    expect(readFileSync(join(root, 'docs/versioning.md'), 'utf8')).toContain(
      'A saved state is not promised to resume in an earlier release: TypeScript 0.9.x, which predates image parts, file parts and tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), does not read correctly a state that holds them, and Python 0.1.0 and Rust 0.1.1, which predate their port ([ADR 0026](decisions/0026-media-ports-python-rust.md)), refuse it.',
    )
  })
})
