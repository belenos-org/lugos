// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The token lexer behind the architecture checks (ADR 0003, section 1).
import { describe, expect, it } from 'vitest'
import { importSpecifiers, type Token, tokenize } from '../lib/lexer.ts'

const identifiers = (source: string): string[] =>
  tokenize(source)
    .filter((token) => token.kind === 'identifier')
    .map((token) => token.value)
const kinds = (source: string): Token['kind'][] => tokenize(source).map((token) => token.kind)
const specifiers = (source: string) => importSpecifiers(tokenize(source))

describe('tokenize', () => {
  it('drops line and block comments and keeps line numbers', () => {
    const source = "// import x from 'a'\n/* Date\n * from 'b' */ answer"
    expect(tokenize(source)).toEqual([{ kind: 'identifier', value: 'answer', line: 3 }])
  })

  it('reads single- and double-quoted strings with escapes as one token', () => {
    expect(tokenize(`'it\\'s Date' "say \\"fetch\\""`)).toEqual([
      { kind: 'string', value: "it\\'s Date", line: 1 },
      { kind: 'string', value: 'say \\"fetch\\"', line: 1 },
    ])
  })

  it('reads template text as template tokens and nested expressions as code', () => {
    const source = `\`a \${\`b \${inner} Date\`} \${ {key: 1}.key } fetch\` + after`
    expect(identifiers(source)).toEqual(['inner', 'key', 'key', 'after'])
  })

  it('counts lines inside template literals and strings', () => {
    const tokens = tokenize(`\`one\ntwo \${x}\nthree\`\nlast`)
    expect(tokens.find((token) => token.value === 'x')?.line).toBe(2)
    expect(tokens.find((token) => token.value === 'last')?.line).toBe(4)
  })

  it('reads a regular expression after an operator, a keyword or an opening bracket', () => {
    expect(kinds('x = /import [/] Date/g')).toEqual(['identifier', 'punctuator', 'regex'])
    expect(kinds("return /'/.test(a)")[1]).toBe('regex')
    expect(kinds('f(/a/)')).toEqual(['identifier', 'punctuator', 'regex', 'punctuator'])
  })

  it('reads a division after an identifier, a number or a closing bracket', () => {
    expect(kinds('a / b / c').filter((kind) => kind === 'regex')).toEqual([])
    expect(kinds('(a) / 2 / (b)').filter((kind) => kind === 'regex')).toEqual([])
    expect(identifiers("total / count / 'x'")).toEqual(['total', 'count'])
  })

  it('reads multi-character operators as one token', () => {
    expect(tokenize('a === b ?. c').map((token) => token.value)).toEqual([
      'a',
      '===',
      'b',
      '?.',
      'c',
    ])
  })
})

describe('importSpecifiers', () => {
  it('reads static, side-effect, re-export, type and dynamic imports with their lines', () => {
    const source = [
      "import { a } from 'static'",
      "import 'side-effect'",
      "export * from 'star'",
      "export { b as c } from 'named'",
      "import type { T } from 'types'",
      "const m = await import('dynamic')",
      "import d, * as e from 'mixed'",
      "export type * as f from 'type-star'",
    ].join('\n')
    expect(specifiers(source)).toEqual([
      { specifier: 'static', line: 1 },
      { specifier: 'side-effect', line: 2 },
      { specifier: 'star', line: 3 },
      { specifier: 'named', line: 4 },
      { specifier: 'types', line: 5 },
      { specifier: 'dynamic', line: 6 },
      { specifier: 'mixed', line: 7 },
      { specifier: 'type-star', line: 8 },
    ])
  })

  it('ignores import-like text in comments, strings, templates and regular expressions', () => {
    const source = [
      "// import a from 'comment'",
      "/* export * from 'block' */",
      `const s = "import('string')"`,
      `const t = \`\${\`import b from 'template'\`}\``,
      "const r = /import c from 'regex'/u",
    ].join('\n')
    expect(specifiers(source)).toEqual([])
  })

  it('reads a dynamic import nested in a template expression', () => {
    expect(specifiers(`const t = \`\${await import('nested')}\``)).toEqual([
      { specifier: 'nested', line: 1 },
    ])
  })

  it('ignores import.meta, member calls named import and local exports', () => {
    const source = [
      'const u = import.meta.url',
      "loader.import('member')",
      'export const from = 1',
      'export { from }',
      "const v = 'after'",
    ].join('\n')
    expect(specifiers(source)).toEqual([])
  })
})
