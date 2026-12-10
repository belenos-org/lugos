// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M20 T5 (ADR 0025 §8). FR-MED14: the reference writes the two media records,
// `conformance/fixtures/media/{user-image,tool-content}.json`, durable runs interrupted for
// approval whose state stays version 1, and resumes each with the image and the tool content
// byte-equal. FR-MED15: the data corpus is byte-unchanged since M20's base and the reference still
// resumes and opens all of it (the `interop` stage runs the Python and Rust readers on it). The
// two documents say what reads a media record (FR-MED16's readers: `m20-python.check.ts` and
// `m20-rust.check.ts`).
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

/** The corpus files of `tree` that differ from M20's base, are new or are gone, each named. */
function corpusChanges(tree: string): string[] {
  const current: Record<string, string> = {}
  const corpus = join(tree, 'conformance/corpus')
  for (const entry of readdirSync(corpus, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = relative(tree, join(entry.parentPath, entry.name))
    current[path] = createHash('sha256')
      .update(readFileSync(join(tree, path)))
      .digest('hex')
  }
  const base = Object.fromEntries(
    Object.entries(BASE.files).filter(([path]) => path.startsWith('conformance/corpus/')),
  )
  const problems: string[] = []
  for (const path of [...new Set([...Object.keys(base), ...Object.keys(current)])].sort()) {
    const before = base[path]
    const now = current[path]
    if (before === now) continue
    const what =
      before === undefined ? 'new since' : now === undefined ? 'removed since' : 'differs from'
    problems.push(`${path}: ${what} M20's base b4e3018d`)
  }
  return problems
}

describe('the data corpus through M20 (T5)', () => {
  it('FR-MED15: given the corpus typescript-0.9.0, python-0.1.0 and rust-0.1.1, when the reference reads it as the interop stage does, then every record resumes and every store opens as before, and every file is byte-unchanged since M20 base', async () => {
    const { problems, read } = await checkCorpus(root)
    expect(problems).toEqual([])
    const records = Object.keys(BASE.files).filter((path) =>
      /^conformance\/corpus\/[^/]+\/(?:runs\/[^/]+\/record|sealed\/store)\.json$/.test(path),
    )
    expect(read.sort()).toEqual(records.sort())
    expect(corpusChanges(root)).toEqual([])

    // Planted: one byte of a Python 0.1.0 record changed, in a copy of the tree.
    const tree = mkdtempSync(join(tmpdir(), 'lugos-m20-corpus-'))
    try {
      for (const path of ['conformance/corpus', 'conformance/fixtures/runs']) {
        cpSync(join(root, path), join(tree, path), { recursive: true })
      }
      const record = 'conformance/corpus/python-0.1.0/runs/approval-approved/record.json'
      const text = readFileSync(join(tree, record), 'utf8')
      writeFileSync(join(tree, record), text.replace('"Publish my draft."', '"Publish my drafts."'))
      expect(corpusChanges(tree)).toEqual([`${record}: differs from M20's base b4e3018d`])
      expect((await checkCorpus(tree)).problems).toContain(
        `${record}: resumed by the reference, its record differs from conformance/fixtures/runs/approval-approved/final-record.json`,
      )
    } finally {
      rmSync(tree, { recursive: true, force: true })
    }
  })
})

describe('the documents name what reads a media record (M20 T5)', () => {
  it('docs/compatibility.md, as the generator writes it, and docs/versioning.md say that the Python and Rust releases refuse a record with media or tool content and that an earlier TypeScript release is not promised to read it', async () => {
    const matrix = await readCompatibility(root)
    expect(matrix).toContain(
      '- **Images, files and tool content:** the Python and Rust releases above refuse a run record that holds an image part, a file part or tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), without resuming it, until their port wave; `py-check` and `rs-check` test it at every commit with the two records of `conformance/fixtures/media/`.',
    )
    expect(readFileSync(join(root, 'docs/compatibility.md'), 'utf8')).toBe(matrix)
    expect(readFileSync(join(root, 'docs/versioning.md'), 'utf8')).toContain(
      'A saved state is not promised to resume in an earlier release: TypeScript 0.9.x, which predates image parts, file parts and tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), does not read correctly a state that holds them, and the Python and Rust releases that predate them refuse it.',
    )
  })
})
