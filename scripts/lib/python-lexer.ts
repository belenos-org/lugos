// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A small Python tokenizer for the Python gates (ADR 0018, section 8): strings (prefixes, single
// and triple quotes), comments, names, operators, bracket nesting and line continuations, grouped
// into logical statements. No dependency: it reads text, it never runs Python.

export type PyToken = {
  kind: 'name' | 'number' | 'string' | 'op' | 'comment'
  value: string
  /** First and last physical line (1-based) the token spans. */
  line: number
  endLine: number
}

/** A logical statement: its tokens, comments excluded, in source order. */
export type PyStatement = readonly PyToken[]

const STRING_START = /^(?:[rRbBuUfF]|[rR][bBfF]|[bBfF][rR])?(?:'''|"""|'|")/
const NAME = /^[A-Za-z_\u0080-￿][\w\u0080-￿]*/
const NUMBER = /^(?:0[xXoObB][\w]+|\d[\w.]*(?:[eE][+-]?\d+)?[jJ]?|\.\d[\w]*)/

export type PyLexed = { tokens: PyToken[]; statements: PyStatement[] }

/** Tokenizes `source`; an unterminated string runs to the end of the text. */
export function lexPython(source: string): PyLexed {
  const tokens: PyToken[] = []
  const statements: PyToken[][] = []
  let current: PyToken[] = []
  let depth = 0
  let line = 1
  let index = 0
  const end = () => {
    if (current.length > 0) statements.push(current)
    current = []
  }
  const push = (token: PyToken) => {
    tokens.push(token)
    if (token.kind !== 'comment') current.push(token)
  }

  while (index < source.length) {
    const rest = source.slice(index)
    const char = source[index] ?? ''
    if (char === '\n') {
      if (depth === 0) end()
      line++
      index++
      continue
    }
    if (char === '\\' && source[index + 1] === '\n') {
      line++
      index += 2
      continue
    }
    if (char === ' ' || char === '\t' || char === '\r' || char === '\f') {
      index++
      continue
    }
    if (char === '#') {
      const stop = source.indexOf('\n', index)
      const value = source.slice(index, stop === -1 ? source.length : stop)
      push({ kind: 'comment', value, line, endLine: line })
      index += value.length
      continue
    }
    const opening = STRING_START.exec(rest)
    if (opening) {
      const quote = opening[0].replace(/^[A-Za-z]+/, '')
      const start = line
      let cursor = index + opening[0].length
      while (cursor < source.length) {
        const next = source[cursor]
        if (next === '\\') {
          if (source[cursor + 1] === '\n') line++
          cursor += 2
          continue
        }
        if (source.startsWith(quote, cursor)) {
          cursor += quote.length
          break
        }
        if (next === '\n') {
          if (quote.length === 1) break
          line++
        }
        cursor++
      }
      push({ kind: 'string', value: source.slice(index, cursor), line: start, endLine: line })
      index = cursor
      continue
    }
    const name = NAME.exec(rest)
    if (name) {
      push({ kind: 'name', value: name[0], line, endLine: line })
      index += name[0].length
      continue
    }
    const number = NUMBER.exec(rest)
    if (number) {
      push({ kind: 'number', value: number[0], line, endLine: line })
      index += number[0].length
      continue
    }
    if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) depth = Math.max(0, depth - 1)
    if (char === ';' && depth === 0) {
      push({ kind: 'op', value: char, line, endLine: line })
      end()
      index++
      continue
    }
    push({ kind: 'op', value: char, line, endLine: line })
    index++
  }
  end()
  return { tokens, statements: statements.map((statement) => statement.filter(notSemicolon)) }
}

const notSemicolon = (token: PyToken): boolean => !(token.kind === 'op' && token.value === ';')

/** The text of a string token without its prefix and quotes (escapes are left as written). */
export function stringContent(token: PyToken): string {
  const prefix = /^[A-Za-z]*/.exec(token.value)?.[0] ?? ''
  const body = token.value.slice(prefix.length)
  const quote = body.startsWith('"""') || body.startsWith("'''") ? 3 : 1
  return body.slice(quote, body.length - quote)
}

/** The dotted name starting at `start` (`a.b.c`) and the index after it. */
export function dottedName(
  statement: PyStatement,
  start: number,
): { name: string; next: number } | null {
  const first = statement[start]
  if (first?.kind !== 'name') return null
  let name = first.value
  let next = start + 1
  while (statement[next]?.value === '.' && statement[next + 1]?.kind === 'name') {
    name += `.${statement[next + 1]?.value}`
    next += 2
  }
  return { name, next }
}

export type PyImport = { module: string; names: readonly { name: string; alias: string }[] }

/**
 * The imports of a statement: `import a.b as c, d` gives one entry per module (alias in
 * `names[0]`), `from a import b as c` gives the module with its imported names.
 */
export function importsOf(statement: PyStatement): PyImport[] {
  const head = statement[0]?.value
  if (head === 'import') {
    const imports: PyImport[] = []
    let index = 1
    while (index < statement.length) {
      const dotted = dottedName(statement, index)
      if (!dotted) break
      index = dotted.next
      let alias = dotted.name.split('.')[0] ?? dotted.name
      if (statement[index]?.value === 'as' && statement[index + 1]?.kind === 'name') {
        alias = statement[index + 1]?.value ?? alias
        index += 2
      }
      imports.push({ module: dotted.name, names: [{ name: dotted.name, alias }] })
      if (statement[index]?.value !== ',') break
      index++
    }
    return imports
  }
  if (head === 'from') {
    let index = 1
    let module = ''
    while (statement[index]?.value === '.') {
      module += '.'
      index++
    }
    // `from .. import x` names no module after its dots: `import` is the keyword, not a name.
    const dotted = statement[index]?.value === 'import' ? null : dottedName(statement, index)
    if (dotted) {
      module += dotted.name
      index = dotted.next
    }
    if (statement[index]?.value !== 'import') return []
    const names: { name: string; alias: string }[] = []
    for (index++; index < statement.length; index++) {
      const token = statement[index]
      if (token?.kind !== 'name') continue
      if (statement[index + 1]?.value === 'as' && statement[index + 2]?.kind === 'name') {
        names.push({ name: token.value, alias: statement[index + 2]?.value ?? token.value })
        index += 2
      } else names.push({ name: token.value, alias: token.value })
    }
    return [{ module, names }]
  }
  return []
}
