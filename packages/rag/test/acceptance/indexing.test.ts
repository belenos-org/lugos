// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Markdown chunking and indexing that skips unchanged documents (ADR 0004, section 3): FR-R4
// and FR-R5.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { chunkMarkdown, indexDocuments } from '../../src/index.ts'
import { countingEmbedder, recordingVectors } from '../support/doubles.ts'

/** `count` words that appear nowhere else in the document: w<from>, w<from + 1>, … */
const words = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => `w${from + index}`).join(' ')
const codePoints = (text: string) => [...text].length
const blank = (character: string | undefined) => character === undefined || /\s/.test(character)

describe('Markdown chunking', () => {
  it('FR-R4: given a Markdown document with headings, fenced code (one block longer than size) and long sections, when it is chunked with size and overlap, then chunks fit size except an oversize fence or word, overlap by at most overlap on a boundary, never split fenced code, carry their heading path, are identical on a second run, and overlap >= size throws LugosConfigError', () => {
    const size = 80
    const overlap = 24
    const longFence = [
      '```ts',
      ...Array.from({ length: 6 }, (_, line) => `const value${line} = ${line} // line ${line}`),
      '```',
    ].join('\n')
    const shortFence = '```\nok\n```'
    const oversizeWord = `é${'x'.repeat(119)}`
    const document = [
      words(0, 10),
      '',
      '# Guide',
      '',
      '## Install',
      '',
      words(100, 40),
      '',
      longFence,
      '',
      words(200, 8),
      '',
      '## Usage',
      '',
      shortFence,
      words(300, 5),
      '',
      '### Details',
      '',
      `${words(400, 10)} ${oversizeWord} ${words(500, 10)}`,
      '',
      `${words(600, 9)}\n${words(700, 9)}\n${words(800, 9)}`,
    ].join('\n')

    const chunks = chunkMarkdown(document, { size, overlap })
    expect(chunkMarkdown(document, { size, overlap })).toEqual(chunks)

    const placed = chunks.map((chunk) => {
      const start = document.indexOf(chunk.content)
      expect(start).toBeGreaterThanOrEqual(0)
      expect(document.lastIndexOf(chunk.content)).toBe(start)
      return { ...chunk, start, end: start + chunk.content.length }
    })
    for (const chunk of placed) {
      const fits = codePoints(chunk.content) <= size
      expect(fits || chunk.content === longFence || chunk.content === oversizeWord).toBe(true)
      for (const fence of [longFence, shortFence]) {
        const from = document.indexOf(fence)
        const to = from + fence.length
        const disjoint = chunk.end <= from || chunk.start >= to
        expect(disjoint || (chunk.start <= from && chunk.end >= to)).toBe(true)
      }
    }
    expect(chunks.map((chunk) => chunk.content)).toEqual(
      expect.arrayContaining([longFence, oversizeWord]),
    )

    let overlaps = 0
    for (const [index, next] of placed.entries()) {
      const previous = placed[index - 1]
      if (previous === undefined || previous.headingPath.join('/') !== next.headingPath.join('/')) {
        continue
      }
      expect(next.start).toBeGreaterThan(previous.start)
      const shared = document.slice(next.start, Math.max(next.start, previous.end))
      expect(codePoints(shared)).toBeLessThanOrEqual(overlap)
      if (shared.length > 0) overlaps++
      expect(blank(document[next.start - 1])).toBe(true)
      expect(blank(document[previous.end])).toBe(true)
    }
    expect(overlaps).toBeGreaterThan(0)

    const pathOf = (word: string) =>
      chunks.find((chunk) => chunk.content.split(/\s/).includes(word))?.headingPath
    expect(pathOf('w0')).toEqual([])
    expect(pathOf('w100')).toEqual(['Guide', 'Install'])
    expect(pathOf('w300')).toEqual(['Guide', 'Usage'])
    expect(pathOf('w800')).toEqual(['Guide', 'Usage', 'Details'])
    for (const word of document.match(/\bw\d+\b/g) ?? []) {
      expect(pathOf(word)).toBeDefined()
    }

    expect(() => chunkMarkdown(document, { size, overlap: size })).toThrow(LugosConfigError)
    expect(() => chunkMarkdown(document, { size, overlap: size + 1 })).toThrow(LugosConfigError)
  })
})

describe('indexDocuments', () => {
  it('FR-R5: given an indexed document, when it is indexed again unchanged and then changed, then unchanged makes 0 embedding calls and no write, and changed is re-embedded and replaced atomically with ids <documentId>#<index>', async () => {
    const embedder = countingEmbedder()
    const vectors = recordingVectors()
    const chunking = { size: 60, overlap: 10 }
    const text = `# Café\n\n${words(0, 30)}\n\n## Menu\n\n${words(100, 20)}`
    const indexed = (documentText: string) =>
      indexDocuments({
        embedder,
        vectors,
        chunking,
        documents: [{ documentId: 'cafe', text: documentText, metadata: { status: 'published' } }],
      })

    expect(await indexed(text)).toEqual({ indexed: ['cafe'], unchanged: [] })
    const first = await vectors.fingerprint('cafe')
    embedder.calls.length = 0
    vectors.writes.length = 0

    const sameText = text.normalize('NFD').replaceAll('\n', '\r\n')
    expect(await indexed(sameText)).toEqual({ indexed: [], unchanged: ['cafe'] })
    expect(embedder.calls).toEqual([])
    expect(vectors.writes).toEqual([])

    const changed = `${text}\n\n## Hours\n\n${words(200, 12)}`
    expect(await indexed(changed)).toEqual({ indexed: ['cafe'], unchanged: [] })
    const contents = chunkMarkdown(changed, chunking).map((chunk) => chunk.content)
    expect(embedder.calls).toEqual([contents])
    const ids = contents.map((_, index) => `cafe#${index}`)
    expect(vectors.writes).toEqual([{ kind: 'replace', documentId: 'cafe', ids }])
    expect(await vectors.fingerprint('cafe')).not.toBe(first)

    const [vector = []] = (
      await embedder.embed({ values: ['w0'], signal: new AbortController().signal })
    ).embeddings
    const stored = await vectors.query({ vector, topK: 100, filter: [] })
    expect(stored.map((hit) => hit.id).sort()).toEqual([...ids].sort())
  })
})
