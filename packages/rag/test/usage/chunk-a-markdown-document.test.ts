// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: cut a Markdown document into chunks before embedding it.
// `indexDocuments` calls `chunkMarkdown` for you; call it yourself to preview the chunks of a
// document and pick `size` and `overlap`. Sizes count Unicode code points.
import { LugosConfigError } from '@lugos/core'
import { type Chunk, type ChunkOptions, chunkMarkdown } from '@lugos/rag'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('chunk a Markdown document', () => {
  it('FR-R4: given a Markdown article with text before its first heading, sibling sections, a fenced code block longer than size and a word longer than size, when it is chunked with size 40 and overlap 12, then each chunk fits 40 code points except the code block and the long word, consecutive chunks of a section share at most 12 code points on word boundaries, the code block is one chunk, each chunk carries the titles of its headings, a second run gives the same chunks, and an overlap equal to size throws LugosConfigError', () => {
    const article = [
      'Tides rise and fall twice a day.',
      '',
      '# Tides',
      '',
      '## Causes',
      '',
      'The Moon pulls the near side of the sea, and the far side lags behind it.',
      '',
      '```ts',
      '# not a heading: a comment in a code block',
      'const hours = 12.42',
      '```',
      '',
      '## Effects',
      '',
      'Harbours plan around high water.',
      'Pneumonoultramicroscopicsilicovolcanoconiosis is a long word.',
    ].join('\n')
    const options: ChunkOptions = { size: 40, overlap: 12 }

    const chunks = chunkMarkdown(article, options)

    expect(chunks).toEqual([
      { content: 'Tides rise and fall twice a day.', headingPath: [] },
      { content: 'The Moon pulls the near side of the sea,', headingPath: ['Tides', 'Causes'] },
      // The next chunk starts with the last words of the previous one: "of the sea," (11).
      { content: 'of the sea, and the far side lags behind', headingPath: ['Tides', 'Causes'] },
      { content: 'lags behind it.', headingPath: ['Tides', 'Causes'] },
      {
        content: '```ts\n# not a heading: a comment in a code block\nconst hours = 12.42\n```',
        headingPath: ['Tides', 'Causes'],
      },
      { content: 'Harbours plan around high water.', headingPath: ['Tides', 'Effects'] },
      {
        content: 'Pneumonoultramicroscopicsilicovolcanoconiosis',
        headingPath: ['Tides', 'Effects'],
      },
      { content: 'is a long word.', headingPath: ['Tides', 'Effects'] },
    ])
    expect(chunkMarkdown(article, options)).toEqual(chunks)
    expectTypeOf(chunks).toEqualTypeOf<readonly Chunk[]>()

    expect(() => chunkMarkdown(article, { size: 40, overlap: 40 })).toThrow(LugosConfigError)
  })

  it('given sections longer than size, when they are chunked, then a cut falls on a paragraph break first, then on a line break, then between words, and a character outside the BMP, such as an emoji, counts once', () => {
    const contents = (markdown: string, size: number) =>
      chunkMarkdown(markdown, { size, overlap: 0 }).map((chunk) => chunk.content)

    // The paragraph break comes first, although the first line would fit with "cc dd".
    expect(contents('aa bb\n\ncc dd\nee ff gg', 16)).toEqual(['aa bb', 'cc dd\nee ff gg'])
    // No paragraph break: the line break, then a space.
    expect(contents('aa bb\ncc dd ee ff gg', 12)).toEqual(['aa bb', 'cc dd ee ff', 'gg'])
    // Six code points fit in a chunk of size 6, though they take eleven UTF-16 units.
    expect(contents('🎭🎭🎭 🎭🎭', 6)).toEqual(['🎭🎭🎭 🎭🎭'])
    expect(contents('🎭🎭🎭 🎭🎭', 5)).toEqual(['🎭🎭🎭', '🎭🎭'])
  })

  it('given headings of several levels, closing hashes, a title ending in #, fences of backticks and tildes and an unclosed fence, when the document is chunked, then a heading replaces those of its level and deeper, a heading line inside a fence is code, a fence closes only on a line holding a long enough run of its own character alone, and an unclosed fence runs to the end', () => {
    const markdown = '# A\n### C ###\nc\n## B\nb\n## C#\nsharp\n# D\nd'
    expect(chunkMarkdown(markdown, { size: 10, overlap: 0 })).toEqual([
      { content: 'c', headingPath: ['A', 'C'] }, // " ###" closes the heading: it is dropped
      { content: 'b', headingPath: ['A', 'B'] }, // B replaces C, which is deeper
      { content: 'sharp', headingPath: ['A', 'C#'] }, // "#" without a space before it is text
      { content: 'd', headingPath: ['D'] },
    ])

    // `#tag` lacks the space and seven hashes are too many: neither is a heading.
    expect(chunkMarkdown('#tag\n####### seven', { size: 40, overlap: 0 })).toEqual([
      { content: '#tag\n####### seven', headingPath: [] },
    ])

    // A four-backtick fence is not closed by three backticks or by tildes.
    const fence = '````md\n# not a heading\n```\n~~~~\n````'
    expect(chunkMarkdown(`# Real\n${fence}\nafter`, { size: 100, overlap: 0 })).toEqual([
      { content: `${fence}\nafter`, headingPath: ['Real'] },
    ])
    // A fence closes only on a line holding its marker alone: "```python" inside it is code.
    const nested = '```md\n```python\n# a comment\n```'
    expect(chunkMarkdown(`# Real\n${nested}\nafter`, { size: 100, overlap: 0 })).toEqual([
      { content: `${nested}\nafter`, headingPath: ['Real'] },
    ])

    // A fence left open swallows the rest of the document, headings included.
    expect(
      chunkMarkdown('before\n~~~\ncode\n# still code\n\n', { size: 10, overlap: 0 }).map(
        (chunk) => chunk.content,
      ),
    ).toEqual(['before', '~~~\ncode\n# still code'])
  })

  it('given CR or CRLF line endings, an empty document, headings without text, and a word that would not fit after the overlap, when the document is chunked, then line endings read as LF, empty sections give no chunk, and the next chunk starts without overlap rather than exceed size', () => {
    const contents = (markdown: string, size: number, overlap = 0) =>
      chunkMarkdown(markdown, { size, overlap }).map((chunk) => chunk.content)

    expect(contents('# A\r\none two\r\n\r\nthree\rfour', 40)).toEqual(['one two\n\nthree\nfour'])
    expect(contents('', 40)).toEqual([])
    expect(contents('# Title\n\n## Empty\n', 40)).toEqual([])
    // "cc" would repeat, but "cc dddddddd" is longer than 8: no overlap this time.
    expect(contents('aa bb cc dddddddd', 8, 3)).toEqual(['aa bb cc', 'dddddddd'])
    expect(contents('aa bb cc dd', 8, 3)).toEqual(['aa bb cc', 'cc dd'])
  })

  it('given a size that is not a positive integer or an overlap that is negative, fractional or not below size, when the document is chunked, then LugosConfigError is thrown', () => {
    for (const options of [
      { size: 0, overlap: 0 },
      { size: 1.5, overlap: 0 },
      { size: 10, overlap: -1 },
      { size: 10, overlap: 0.5 },
      { size: 10, overlap: 10 },
    ]) {
      expect(() => chunkMarkdown('Some text.', options)).toThrow(LugosConfigError)
    }
    // @ts-expect-error: the overlap has no default; pass 0 for none.
    expect(() => chunkMarkdown('Some text.', { size: 10 })).toThrow(LugosConfigError)
  })
})
