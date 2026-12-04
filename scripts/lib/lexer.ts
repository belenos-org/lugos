// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A small token lexer for the architecture checks (ADR 0003, section 1). It knows comments,
// strings, template literals with nested `${}` and regular-expression literals, so that text
// inside them is never read as code. It is not a parser: it serves check-deps and the other checks,
// and, with spans, the title extractor of the cross-language suite (ADR 0018, section 4).

export type Token = {
  kind: 'identifier' | 'string' | 'template' | 'number' | 'regex' | 'punctuator'
  /** Identifier name, operator, or the text between the quotes, delimiters or slashes. */
  value: string
  /** One-based line where the token starts. */
  line: number
}
/** A token with its source offsets: `source.slice(start, end)` is its text, delimiters included. */
export type SpannedToken = Token & { start: number; end: number }
export type ImportSpecifier = { specifier: string; line: number }

const PUNCTUATORS = [
  '>>>=',
  '...',
  '===',
  '!==',
  '**=',
  '<<=',
  '>>=',
  '>>>',
  '&&=',
  '||=',
  '??=',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '**',
  '<<',
  '>>',
]
/** Keywords after which a `/` starts a regular expression rather than a division. */
const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])
const IDENTIFIER_CHAR = /[\w$\u0080-\uffff]/
const DIGIT = /[0-9]/

/** A `/` after an operand is a division; anywhere else it starts a regular expression. */
function regexAllowed(previous: Token | undefined): boolean {
  if (previous === undefined) return true
  switch (previous.kind) {
    case 'identifier':
      return REGEX_KEYWORDS.has(previous.value)
    case 'punctuator':
      return ![')', ']', '++', '--'].includes(previous.value)
    default:
      return false
  }
}

class Lexer {
  readonly tokens: (Token | SpannedToken)[] = []
  private index = 0
  private line = 1
  private braceDepth = 0
  /** Brace depth at which each open template expression `${` started. */
  private readonly templates: number[] = []

  constructor(
    private readonly source: string,
    private readonly spans = false,
  ) {}

  run(): (Token | SpannedToken)[] {
    while (this.index < this.source.length) this.next()
    return this.tokens
  }

  private peek(offset = 0): string {
    return this.source[this.index + offset] ?? ''
  }

  /** Advances over `count` characters, counting line breaks. */
  private advance(count = 1): string {
    const text = this.source.slice(this.index, this.index + count)
    for (const char of text) if (char === '\n') this.line += 1
    this.index += count
    return text
  }

  /** Adds a token; with spans, it starts at `start` and ends at `end` (by default, here). */
  private push(kind: Token['kind'], value: string, line: number, start: number, end = this.index) {
    this.tokens.push(this.spans ? { kind, value, line, start, end } : { kind, value, line })
  }

  private next() {
    const char = this.peek()
    const pair = char + this.peek(1)
    if (/\s/.test(char)) this.advance()
    else if (pair === '//') this.skipUntil('\n', 0)
    else if (pair === '/*') this.skipUntil('*/', 2)
    else if (char === '"' || char === "'") this.readString(char)
    else if (char === '`') this.readTemplate()
    else if (char === '/' && regexAllowed(this.tokens.at(-1))) this.readRegex()
    else if (DIGIT.test(char)) this.readWord('number')
    else if (IDENTIFIER_CHAR.test(char)) this.readWord('identifier')
    else this.readPunctuator()
  }

  private skipUntil(end: string, endLength: number) {
    const found = this.source.indexOf(end, this.index + 2)
    const stop = found === -1 ? this.source.length : found + endLength
    this.advance(stop - this.index)
  }

  private readWord(kind: 'identifier' | 'number') {
    const line = this.line
    const start = this.index
    const pattern = kind === 'number' ? /[\w$.]/ : IDENTIFIER_CHAR
    let value = ''
    while (this.index < this.source.length && pattern.test(this.peek())) value += this.advance()
    this.push(kind, value, line, start)
  }

  private readString(quote: string) {
    const line = this.line
    const start = this.index
    this.advance()
    let value = ''
    while (this.index < this.source.length && this.peek() !== quote && this.peek() !== '\n') {
      value += this.advance(this.peek() === '\\' ? 2 : 1)
    }
    this.advance()
    this.push('string', value, line, start)
  }

  /** Reads template text up to the closing backtick or the next `${`. */
  private readTemplate() {
    const line = this.line
    const start = this.index
    this.advance()
    let value = ''
    while (this.index < this.source.length) {
      if (this.peek() === '`') {
        this.advance()
        this.push('template', value, line, start)
        return
      }
      if (this.peek() === '$' && this.peek(1) === '{') {
        this.push('template', value, line, start)
        this.push('punctuator', '${', this.line, this.index, this.index + 2)
        this.advance(2)
        this.templates.push(this.braceDepth)
        return
      }
      value += this.advance(this.peek() === '\\' ? 2 : 1)
    }
    this.push('template', value, line, start)
  }

  private readRegex() {
    const line = this.line
    const start = this.index
    let end = this.index + 1
    let inClass = false
    for (; end < this.source.length; end += 1) {
      const char = this.source[end]
      if (char === '\n') return this.readPunctuator()
      if (char === '\\') end += 1
      else if (char === '[') inClass = true
      else if (char === ']') inClass = false
      else if (char === '/' && !inClass) break
    }
    const body = this.source.slice(this.index + 1, end)
    this.advance(end + 1 - this.index)
    while (IDENTIFIER_CHAR.test(this.peek())) this.advance()
    this.push('regex', body, line, start)
  }

  private readPunctuator() {
    const line = this.line
    const start = this.index
    const char = this.peek()
    if (char === '}' && this.templates.at(-1) === this.braceDepth) {
      this.templates.pop()
      this.readTemplate()
      return
    }
    if (char === '{') this.braceDepth += 1
    if (char === '}') this.braceDepth -= 1
    const operator = PUNCTUATORS.find((p) => this.source.startsWith(p, this.index)) ?? char
    this.advance(operator.length)
    this.push('punctuator', operator, line, start)
  }
}

/** Splits TypeScript or JavaScript source into tokens, dropping whitespace and comments. */
export function tokenize(source: string): Token[] {
  return new Lexer(source).run()
}

/** `tokenize`, with each token's source offsets. */
export function tokenizeWithSpans(source: string): SpannedToken[] {
  return new Lexer(source, true).run().filter((token): token is SpannedToken => 'start' in token)
}

const isWord = (token: Token | undefined, value: string): boolean =>
  token?.kind === 'identifier' && token.value === value
const isPunctuator = (token: Token | undefined, value: string): boolean =>
  token?.kind === 'punctuator' && token.value === value
/** Tokens that may appear between `import`/`export` and `from` in a declaration. */
const CLAUSE_PUNCTUATORS = new Set(['{', '}', ',', '*'])

/** The string after `from` in an import or export clause starting at `start`, if any. */
function fromClause(tokens: readonly Token[], start: number): Token | undefined {
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === undefined) return undefined
    if (isWord(token, 'import') || isWord(token, 'export')) return undefined
    if (isWord(token, 'from') && tokens[index + 1]?.kind === 'string') return tokens[index + 1]
    const inClause =
      token.kind === 'identifier' ||
      (token.kind === 'punctuator' && CLAUSE_PUNCTUATORS.has(token.value))
    if (!inClause) return undefined
  }
  return undefined
}

function importAt(tokens: readonly Token[], index: number): Token | undefined {
  const next = tokens[index + 1]
  if (next?.kind === 'string') return next
  if (isPunctuator(next, '(')) {
    const argument = tokens[index + 2]
    return argument?.kind === 'string' ? argument : undefined
  }
  if (isPunctuator(next, '.')) return undefined
  return fromClause(tokens, index + 1)
}

/**
 * The specifiers of static imports, side-effect imports, `export … from` and dynamic
 * `import('…')` with a literal argument, in source order.
 */
export function importSpecifiers(tokens: readonly Token[]): ImportSpecifier[] {
  const specifiers: ImportSpecifier[] = []
  tokens.forEach((token, index) => {
    if (isPunctuator(tokens[index - 1], '.') || isPunctuator(tokens[index - 1], '?.')) return
    let found: Token | undefined
    if (isWord(token, 'import')) found = importAt(tokens, index)
    else if (isWord(token, 'export')) found = fromClause(tokens, index + 1)
    if (found) specifiers.push({ specifier: found.value, line: found.line })
  })
  return specifiers
}
