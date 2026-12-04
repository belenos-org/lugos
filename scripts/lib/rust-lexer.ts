// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A small Rust scanner for the gates (ADR 0018, sections 8 and 9): it tells comments (line, block,
// nested block, documentation) from code, and string and character literals (raw and byte ones
// included) from both, without a Rust parser. Lifetimes (`'a`) are code, not characters.

export type RustScan = {
  /** The source with comments and literal contents blanked; line breaks are kept. */
  code: string
  /** The 1-based lines holding code or a literal: what the size report counts. */
  codeLines: Set<number>
}

const isIdentifier = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}_]/u.test(char)

/** The length of a raw or plain string prefix at `index` (`r#"`, `br"`, `"`, …), or 0. */
function stringStart(
  source: string,
  index: number,
): { open: number; hashes: number; raw: boolean } {
  if (isIdentifier(source[index - 1])) {
    return { open: 0, hashes: 0, raw: false }
  }
  let position = index
  if (source[position] === 'b' || source[position] === 'c') position++
  const raw = source[position] === 'r'
  if (raw) position++
  let hashes = 0
  while (raw && source[position] === '#') {
    hashes++
    position++
  }
  if (source[position] !== '"') return { open: 0, hashes: 0, raw: false }
  return { open: position - index + 1, hashes, raw }
}

/** Scans `source`; see `RustScan`. */
export function lexRust(source: string): RustScan {
  const out: string[] = []
  const codeLines = new Set<number>()
  let line = 1
  let index = 0
  const blank = (char: string) => out.push(char === '\n' ? '\n' : ' ')
  const advance = (keep: boolean, mark: boolean) => {
    const char = source[index] ?? ''
    if (char === '\n') line++
    else if (mark && !/\s/.test(char)) codeLines.add(line)
    if (keep) out.push(char)
    else blank(char)
    index++
  }

  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') advance(false, false)
      continue
    }
    if (char === '/' && next === '*') {
      let depth = 0
      do {
        if (source[index] === '/' && source[index + 1] === '*') {
          depth++
          advance(false, false)
          advance(false, false)
        } else if (source[index] === '*' && source[index + 1] === '/') {
          depth--
          advance(false, false)
          advance(false, false)
        } else advance(false, false)
      } while (depth > 0 && index < source.length)
      continue
    }
    const string = stringStart(source, index)
    if (string.open > 0) {
      for (let k = 0; k < string.open; k++) advance(true, true)
      const close = `"${'#'.repeat(string.hashes)}`
      while (index < source.length) {
        if (!string.raw && source[index] === '\\') {
          advance(false, true)
          if (index < source.length) advance(false, true)
          continue
        }
        if (source.startsWith(close, index)) {
          for (let k = 0; k < close.length; k++) advance(true, true)
          break
        }
        // Every line a literal spans holds code, blank ones included.
        if (source[index] === '\n') {
          advance(false, true)
          codeLines.add(line)
        } else advance(false, true)
      }
      continue
    }
    if (char === "'") {
      const escaped = next === '\\'
      const width = next === undefined ? 0 : (source.codePointAt(index + 1) ?? 0) > 0xffff ? 2 : 1
      if (escaped || (next !== '\n' && source[index + 1 + width] === "'")) {
        advance(true, true)
        if (escaped) {
          advance(false, true)
          advance(false, true)
        }
        while (index < source.length && source[index] !== "'" && source[index] !== '\n') {
          advance(false, true)
        }
        if (source[index] === "'") advance(true, true)
        continue
      }
    }
    advance(true, true)
  }
  return { code: out.join(''), codeLines }
}
