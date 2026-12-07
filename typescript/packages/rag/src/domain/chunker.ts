// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Markdown chunker (ADR 0004, section 3): sections start at ATX headings outside fenced
// code; a section is cut on paragraph, line and word boundaries into chunks of at most `size`
// code points, consecutive chunks overlapping by at most `overlap`. A fenced block is never
// split, and a fenced block or a word longer than `size` is one chunk on its own.
import { LugosConfigError } from '@lugos/core'

/** Sizes in Unicode code points; `overlap` is below `size`. */
export type ChunkOptions = { readonly size: number; readonly overlap: number }

/** A piece of a document, with the titles of the headings it sits under, outermost first. */
export type Chunk = { readonly content: string; readonly headingPath: readonly string[] }

/** Throws `LugosConfigError` unless `size` is a positive integer and `overlap` an integer in [0, size). */
export function checkChunkOptions({ size, overlap }: ChunkOptions): void {
  if (!Number.isInteger(size) || size < 1 || !Number.isInteger(overlap) || overlap < 0) {
    throw new LugosConfigError(
      `chunk size must be a positive integer and overlap a non-negative integer, not ${size} and ${overlap}`,
    )
  }
  if (overlap >= size) {
    throw new LugosConfigError(`chunk overlap (${overlap}) must be smaller than size (${size})`)
  }
}

/** An unbreakable run of a section's text, a word or a fenced block, as UTF-16 offsets. */
type Piece = { readonly start: number; readonly end: number }
type Section = { readonly headingPath: readonly string[]; text: string; readonly pieces: Piece[] }

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const FENCE = /^( {0,3})(`{3,}|~{3,})/
const WORD = /\S+/g

function sections(markdown: string): Section[] {
  const done: Section[] = []
  const headings: { level: number; title: string }[] = []
  let section: Section = { headingPath: [], text: '', pieces: [] }
  let fence: { marker: string; start: number } | undefined
  for (const line of markdown.split(/\r\n?|\n/)) {
    const base = section.text.length
    section.text += `${line}\n`
    if (fence !== undefined) {
      const close = FENCE.exec(line)?.[2]
      const closes =
        close !== undefined &&
        close[0] === fence.marker[0] &&
        close.length >= fence.marker.length &&
        line.trim() === close
      if (closes) {
        section.pieces.push({ start: fence.start, end: base + line.trimEnd().length })
        fence = undefined
      }
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      const level = heading[1]?.length ?? 1
      while ((headings.at(-1)?.level ?? 0) >= level) headings.pop()
      headings.push({ level, title: (heading[2] ?? '').trim() })
      done.push(section)
      section = { headingPath: headings.map((entry) => entry.title), text: '', pieces: [] }
      continue
    }
    const open = FENCE.exec(line)
    if (open !== null) {
      fence = { marker: open[2] ?? '```', start: base + (open[1]?.length ?? 0) }
      continue
    }
    for (const word of line.matchAll(WORD)) {
      section.pieces.push({ start: base + word.index, end: base + word.index + word[0].length })
    }
  }
  if (fence !== undefined) {
    section.pieces.push({ start: fence.start, end: section.text.trimEnd().length })
  }
  done.push(section)
  return done
}

const codePoints = (text: string) => [...text].length

function chunkSection({ headingPath, text, pieces }: Section, options: ChunkOptions): Chunk[] {
  // Code point offsets of each piece's start and end, to measure spans without slicing.
  const from: number[] = []
  const to: number[] = []
  let position = 0
  let at = 0
  for (const { start, end } of pieces) {
    position += codePoints(text.slice(at, start))
    from.push(position)
    position += codePoints(text.slice(start, end))
    to.push(position)
    at = end
  }
  const span = (first: number, last: number) => (to[last] ?? 0) - (from[first] ?? 0)
  const gap = (after: number) => text.slice(pieces[after]?.end, pieces[after + 1]?.start)
  const chunks: Chunk[] = []
  let first = 0
  while (first < pieces.length) {
    let last = first
    while (last + 1 < pieces.length && span(first, last + 1) <= options.size) last++
    if (last + 1 < pieces.length) last = strongestBoundary(first, last, gap)
    chunks.push({ content: text.slice(pieces[first]?.start, pieces[last]?.end), headingPath })
    if (last + 1 === pieces.length) break
    // Step back over the pieces the next chunk repeats, within `overlap` and leaving it room
    // for at least one new piece, and always past `first`.
    let next = last + 1
    while (
      next - 1 > first &&
      span(next - 1, last) <= options.overlap &&
      span(next - 1, last + 1) <= options.size
    ) {
      next--
    }
    first = next
  }
  return chunks
}

/** The last piece in [first, last] followed by the strongest boundary: paragraph, line, word. */
function strongestBoundary(first: number, last: number, gap: (after: number) => string): number {
  let end = last
  let best = -1
  for (let candidate = last; candidate >= first && best < 2; candidate--) {
    const between = gap(candidate)
    const level = /\n[ \t]*\n/.test(between) ? 2 : between.includes('\n') ? 1 : 0
    if (level > best) [best, end] = [level, candidate]
  }
  return end
}

/**
 * Cuts a Markdown document into chunks, in document order. The same text and options always
 * give the same chunks. Throws `LugosConfigError` for invalid options, such as `overlap ≥ size`.
 */
export function chunkMarkdown(markdown: string, options: ChunkOptions): readonly Chunk[] {
  checkChunkOptions(options)
  return sections(markdown).flatMap((section) => chunkSection(section, options))
}
