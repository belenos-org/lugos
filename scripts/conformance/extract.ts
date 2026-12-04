// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The title extractor of the spec suite (ADR 0018, section 4). It reads a reference test file with
// the token lexer and lists its title entries in source order: `plain` for a literal title,
// `each` for a `.each` table, `template` for a title holding `${…}`, `dynamic` for a title computed
// at run time, with the contract factories that dynamic site runs. A literal `describe` title gives
// no entry. Only `test`, `it` and `describe` imported from `vitest` are read. The plain-text
// counts are taken without the lexer, so that the two readings check each other.
import { type SpannedToken, tokenizeWithSpans } from '../lib/lexer.ts'

export type TitleEntry =
  | { readonly kind: 'plain'; readonly title: string }
  | { readonly kind: 'each'; readonly title: string; readonly cases: number | null }
  | { readonly kind: 'template'; readonly title: string }
  | { readonly kind: 'dynamic'; readonly source: string }
  | { readonly kind: 'contract'; readonly contract: string; readonly title: string }

/** A contract factory call a dynamic site runs, with the keys of its object argument, if any. */
export type ContractCall = { readonly contract: string; readonly keys: readonly string[] | null }

/** What the lexer reads: the entries, with the contract calls of each dynamic entry by index. */
export type Extraction = {
  readonly entries: readonly TitleEntry[]
  readonly contracts: ReadonlyMap<number, readonly ContractCall[]>
}

const TEST_FUNCTIONS = new Set(['test', 'it', 'describe'])
const isPunctuator = (token: SpannedToken | undefined, value: string) =>
  token?.kind === 'punctuator' && token.value === value
const isWord = (token: SpannedToken | undefined, value: string) =>
  token?.kind === 'identifier' && token.value === value
const OPENERS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '${': '}' }

/** The index of the token closing the bracket at `open`. */
function closing(tokens: readonly SpannedToken[], open: number): number {
  let depth = 0
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token?.kind !== 'punctuator') continue
    if (token.value in OPENERS) depth += 1
    else if (token.value === ')' || token.value === ']' || token.value === '}') depth -= 1
    if (depth === 0) return index
  }
  return tokens.length - 1
}

/** The index of the last token of the template literal starting at `first`. */
function templateEnd(tokens: readonly SpannedToken[], source: string, first: number): number {
  let depth = 0
  for (let index = first; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (isPunctuator(token, '${')) depth += 1
    else if (token?.kind === 'template' && source[token.start] === '}') depth -= 1
    if (token?.kind === 'template' && depth === 0 && !isPunctuator(tokens[index + 1], '${')) {
      return index
    }
  }
  return tokens.length - 1
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
  '0': '\0',
}

/** The value of a string or template text as the lexer read it, escapes included. */
export function cook(raw: string): string {
  return raw.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g,
    (_match, sequence: string) => {
      if (sequence.startsWith('u{'))
        return String.fromCodePoint(Number.parseInt(sequence.slice(2), 16))
      if (sequence.length > 1 && (sequence[0] === 'u' || sequence[0] === 'x')) {
        return String.fromCharCode(Number.parseInt(sequence.slice(1), 16))
      }
      if (
        sequence === '\n' ||
        sequence === '\r\n' ||
        sequence === '\u2028' ||
        sequence === '\u2029'
      ) {
        return ''
      }
      return ESCAPES[sequence] ?? sequence
    },
  )
}

/** The names a file imports from `vitest` among `test`, `it` and `describe`, by local name. */
function vitestNames(tokens: readonly SpannedToken[]): Set<string> {
  const names = new Set<string>()
  tokens.forEach((token, index) => {
    if (!isWord(token, 'import') || !isPunctuator(tokens[index + 1], '{')) return
    const close = closing(tokens, index + 1)
    if (!isWord(tokens[close + 1], 'from') || tokens[close + 2]?.value !== 'vitest') return
    for (let at = index + 2; at < close; at += 1) {
      const name = tokens[at]
      if (name?.kind !== 'identifier' || !TEST_FUNCTIONS.has(name.value)) continue
      if (isPunctuator(tokens[at - 1], '{') || isPunctuator(tokens[at - 1], ',')) {
        const local = isWord(tokens[at + 1], 'as') ? tokens[at + 2]?.value : name.value
        if (local !== undefined) names.add(local)
      }
    }
  })
  return names
}

/** The number of elements of an array literal at `open`, or `null` if it is not a static one. */
function staticCount(tokens: readonly SpannedToken[], open: number, end: number): number | null {
  if (!isPunctuator(tokens[open], '[') || closing(tokens, open) !== end) return null
  let depth = 0
  let count = 0
  let pending = false
  for (let index = open + 1; index < end; index += 1) {
    const token = tokens[index]
    if (depth === 0 && isPunctuator(token, '...')) return null
    if (token?.kind === 'punctuator' && token.value in OPENERS) depth += 1
    else if (token?.kind === 'punctuator' && [')', ']', '}'].includes(token.value)) depth -= 1
    if (depth === 0 && isPunctuator(token, ',')) {
      if (pending) count += 1
      pending = false
    } else pending = true
  }
  return pending ? count + 1 : count
}

/** The contract factories called between `from` and `to`, with their object argument's keys. */
function contractCalls(tokens: readonly SpannedToken[], from: number, to: number): ContractCall[] {
  const calls: ContractCall[] = []
  for (let index = from; index < to; index += 1) {
    const token = tokens[index]
    if (token?.kind !== 'identifier' || !token.value.endsWith('Contract')) continue
    if (isPunctuator(tokens[index - 1], '.') || !isPunctuator(tokens[index + 1], '(')) continue
    let keys: string[] | null = null
    if (isPunctuator(tokens[index + 2], '{')) {
      keys = []
      const close = closing(tokens, index + 2)
      let depth = 0
      for (let at = index + 2; at < close; at += 1) {
        const item = tokens[at]
        if (item?.kind === 'punctuator' && item.value in OPENERS) depth += 1
        else if (item?.kind === 'punctuator' && [')', ']', '}'].includes(item.value)) depth -= 1
        const after = tokens[at + 1]
        const keyed =
          isPunctuator(after, ':') || isPunctuator(after, ',') || isPunctuator(after, '}')
        const first = isPunctuator(tokens[at - 1], '{') || isPunctuator(tokens[at - 1], ',')
        if (
          depth === 1 &&
          first &&
          keyed &&
          (item?.kind === 'identifier' || item?.kind === 'string')
        ) {
          keys.push(item.value)
        }
      }
    }
    calls.push({ contract: token.value, keys })
  }
  return calls
}

/** The contract calls a dynamic site at `site` runs: those of its enclosing `for … of` header. */
function siteContracts(tokens: readonly SpannedToken[], site: number): ContractCall[] {
  for (let index = site - 1; index >= 0; index -= 1) {
    if (!isWord(tokens[index], 'for') || !isPunctuator(tokens[index + 1], '(')) continue
    const close = closing(tokens, index + 1)
    if (close >= site) continue
    const bodyStart = close + 1
    const inBody = isPunctuator(tokens[bodyStart], '{')
      ? closing(tokens, bodyStart) > site
      : bodyStart === site
    if (!inBody) return []
    const direct = contractCalls(tokens, index + 2, close)
    if (direct.length > 0) return direct
    const of = tokens.findIndex((token, at) => at > index && at < close && isWord(token, 'of'))
    const name = tokens[of + 1]
    if (of === -1 || name?.kind !== 'identifier' || of + 2 !== close) return []
    for (let at = index - 1; at >= 0; at -= 1) {
      const declared = tokens[at]
      if (declared?.kind !== 'identifier' || declared.value !== name.value) continue
      if (!['const', 'let'].includes(tokens[at - 1]?.value ?? '')) continue
      if (!isPunctuator(tokens[at + 1], '=')) continue
      const start = at + 2
      const opener = isPunctuator(tokens[start + 1], '(') ? start + 1 : start
      return contractCalls(tokens, start, closing(tokens, opener) + 1)
    }
    return []
  }
  return []
}

/** The title entries of a test file, with the contract calls of its dynamic sites. */
export function extractEntries(source: string): Extraction {
  const tokens = tokenizeWithSpans(source)
  const names = vitestNames(tokens)
  const entries: TitleEntry[] = []
  const contracts = new Map<number, readonly ContractCall[]>()
  for (let index = 0; index < tokens.length; index += 1) {
    const callee = tokens[index]
    if (callee?.kind !== 'identifier' || !names.has(callee.value)) continue
    if (isPunctuator(tokens[index - 1], '.') || isPunctuator(tokens[index - 1], '?.')) continue
    let at = index + 1
    const modifiers: string[] = []
    while (isPunctuator(tokens[at], '.') && tokens[at + 1]?.kind === 'identifier') {
      modifiers.push(tokens[at + 1]?.value ?? '')
      at += 2
    }
    if (!isPunctuator(tokens[at], '(')) continue
    if (modifiers.includes('each')) {
      const tableClose = closing(tokens, at)
      const titleAt = tableClose + 2
      const title = tokens[titleAt]
      if (!isPunctuator(tokens[tableClose + 1], '(') || title === undefined) continue
      const text =
        title.kind === 'string'
          ? cook(title.value)
          : source.slice(
              title.start + 1,
              (tokens[templateEnd(tokens, source, titleAt)]?.end ?? title.end) - 1,
            )
      entries.push({
        kind: 'each',
        title: text,
        cases: staticCount(tokens, at + 1, tableClose - 1),
      })
      index = titleAt
      continue
    }
    const first = tokens[at + 1]
    if (first?.kind === 'string' && [',', ')'].includes(tokens[at + 2]?.value ?? '')) {
      if (callee.value !== 'describe') entries.push({ kind: 'plain', title: cook(first.value) })
      continue
    }
    if (first?.kind === 'template' && source[first.start] === '`') {
      const last = templateEnd(tokens, source, at + 1)
      const after = tokens[last + 1]
      if (isPunctuator(after, ',') || isPunctuator(after, ')')) {
        if (last === at + 1) {
          if (callee.value !== 'describe') entries.push({ kind: 'plain', title: cook(first.value) })
        } else {
          const end = tokens[last]?.end ?? first.end
          entries.push({ kind: 'template', title: source.slice(first.start + 1, end - 1) })
        }
        continue
      }
    }
    const end = tokens[closing(tokens, at)]?.end ?? callee.end
    contracts.set(entries.length, siteContracts(tokens, index))
    entries.push({ kind: 'dynamic', source: source.slice(callee.start, end) })
  }
  return { entries, contracts }
}

/** Plain-text counts of a file, read without the lexer (ADR 0018, section 4). */
export type PlainCounts = {
  readonly each: number
  readonly template: number
  readonly dynamic: number
}

/** Counts `.each(` call sites, template titles and non-literal titles with regular expressions. */
export function plainTextCounts(source: string): PlainCounts {
  const imported = /import\s*\{([^}]*)\}\s*from\s*'vitest'/.exec(source)?.[1] ?? ''
  const names = ['test', 'it', 'describe'].filter((name) =>
    new RegExp(`(^|[\\s,{])${name}\\s*(,|$)`).test(imported),
  )
  if (names.length === 0) return { each: 0, template: 0, dynamic: 0 }
  const callee = `(?<![\\w$.])(?:${names.join('|')})`
  const count = (pattern: string) => source.match(new RegExp(pattern, 'g'))?.length ?? 0
  return {
    each: count(`${callee}\\.each\\(`),
    template: count(`${callee}(?:\\.(?!each\\b)\\w+)*\\(\\s*\`(?:[^\`\\\\]|\\\\.)*?\\$\\{`),
    dynamic: count(`${callee}(?:\\.(?!each\\b)\\w+)*\\((?!\\s*['"\`])`),
  }
}
