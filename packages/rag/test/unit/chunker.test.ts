// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Markdown chunker's edge cases: line endings, fences, headings and options.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { chunkMarkdown } from '../../src/domain/chunker.ts'

const contents = (markdown: string, size = 40, overlap = 0) =>
  chunkMarkdown(markdown, { size, overlap }).map((chunk) => chunk.content)

describe('chunkMarkdown', () => {
  it('reads CR and CRLF line endings as LF', () => {
    expect(contents('# A\r\none two\r\n\r\nthree\rfour')).toEqual(['one two\n\nthree\nfour'])
  })

  it('gives no chunk for an empty document or a heading without text', () => {
    expect(contents('')).toEqual([])
    expect(contents('# Title\n\n## Empty\n')).toEqual([])
  })

  it('keeps a heading inside fenced code as code, and closes a fence only with a long enough run of its character', () => {
    const fence = '````md\n# not a heading\n```\n~~~~\n````'
    expect(chunkMarkdown(`# Real\n${fence}\nafter`, { size: 100, overlap: 0 })).toEqual([
      { content: `${fence}\nafter`, headingPath: ['Real'] },
    ])
  })

  it('runs an unclosed fence to the end of the document', () => {
    expect(contents('before\n~~~\ncode\n# still code\n\n', 10)).toEqual([
      'before',
      '~~~\ncode\n# still code',
    ])
  })

  it('pops headings of the same or a deeper level and strips closing hashes', () => {
    const chunks = chunkMarkdown('# A\n### C ###\nc\n## B\nb\n# D\nd', { size: 10, overlap: 0 })
    expect(chunks.map((chunk) => chunk.headingPath)).toEqual([['A', 'C'], ['A', 'B'], ['D']])
  })

  it('does not read #word or seven hashes as a heading', () => {
    expect(chunkMarkdown('#tag\n####### seven', { size: 40, overlap: 0 })).toEqual([
      { content: '#tag\n####### seven', headingPath: [] },
    ])
  })

  it('counts code points, so a character outside the BMP counts once', () => {
    expect(contents('🎭🎭🎭 🎭🎭', 6)).toEqual(['🎭🎭🎭 🎭🎭'])
    expect(contents('🎭🎭🎭 🎭🎭', 5)).toEqual(['🎭🎭🎭', '🎭🎭'])
  })

  it('prefers a paragraph boundary to a line boundary, and a line boundary to a word boundary', () => {
    expect(contents('aa bb\n\ncc dd\nee ff gg', 16)).toEqual(['aa bb', 'cc dd\nee ff gg'])
    expect(contents('aa bb\ncc dd ee ff gg', 12)).toEqual(['aa bb', 'cc dd ee ff', 'gg'])
  })

  it('does not overlap into a chunk when the next piece would not fit', () => {
    expect(contents('aa bb cc dddddddd', 8, 3)).toEqual(['aa bb cc', 'dddddddd'])
    expect(contents('aa bb cc dd', 8, 3)).toEqual(['aa bb cc', 'cc dd'])
  })

  it('throws LugosConfigError for a size or an overlap that is not a valid integer', () => {
    for (const options of [
      { size: 0, overlap: 0 },
      { size: 1.5, overlap: 0 },
      { size: 10, overlap: -1 },
      { size: 10, overlap: 0.5 },
      { size: 10, overlap: 10 },
    ]) {
      expect(() => chunkMarkdown('text', options)).toThrow(LugosConfigError)
    }
  })
})
