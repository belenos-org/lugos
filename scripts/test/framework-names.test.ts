// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG41, amended on 7 Dec (decisions, 7 Dec, "Maintainer: documents may name other
// frameworks"): the documentation may name and compare other agent frameworks; the code does not.
// No source file of typescript/, python/, rust/ or scripts/ names another agent framework. The
// names are kept as SHA-256 digests, so that this file, which is code, names none of them either.
// It replaces the M15 document scan of m15-evidence.test.ts, removed through a pin-window entry
// the maintainer allowed outside M18 (decisions, 7 Dec, "Maintainer: a window entry outside M18").
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../..')
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** SHA-256 digests of the lowercase names of other agent frameworks (clear list: local.md). */
const FRAMEWORKS: ReadonlySet<string> = new Set([
  '07c6b9b5d5617e3120c04022ee800a285cc746f657719927fa29a8cdcd493366',
  '11e0e34bd35e12185cfacd5e5a256ab4292bfa3616d8d5b74e20eca36feed228',
  '2086d0f715be4a4ddc952562fd2ebf4b87103aa1c20577746b92f887d343f716',
  '2d9a06a5506b1fd9efa9c280e7863a4a20934bf63ae1cf3fea8815347b737536',
  '378d20480713fb84a75d91e7c3dfb420fe535aea0529aab40ae4604fff4efeb5',
  '3a1c177e9457fd9ca858f07e34d29ed922c925c751c8d2b097f0a87ff52e536e',
  '3f29e2edecdbc0a47b91f17802840b8d1a745e2d9fe7a14f63489c0d2f5bff34',
  '57090017a8df30273ee714bb3d7d7f55db7f7e1c3063b9b4aa3c6a5d852bd981',
  '5e990a9d7965a852a4fae78ee0e8d4bd76347263275b9935ef9821916989a9a9',
  '6c8f4e88ef789f9941f1e8120bd538d9edcf60be64d915f4f999edf76ea2c9b2',
  '754b113d548b44699cbba64d14b70753a3c33aa34c9c55236fbba06226f73d65',
  'ad3fc2c957602b6377c2bb1aba065717736fab1d12de083a7edb1206757dd788',
  'b30aa33f2f5a51835c42a70168f8271c63e3e9171d211a63563443c366bf7844',
  'c974063d44d9203f544c5c58e29cd1ea4842f70c8e5c947bf7fa60cffec89ca6',
  'f15fec7e3baa8938b4b404fb5e157a65f68e9b96df382b6db162b391692a473d',
  'f3f2184b56f946c6275818ac52ec46744944aa53a6bc8b65d6c796db83529fee',
  'fc5d59d6913ddf04504cad4b89e9f7182a0153158e6d1eafca1f21938b491d36',
])

/**
 * What the scan has learned for one digest set: each distinct word gets a number, whether its
 * digest is in the set, and each pair met so far, keyed by its two numbers, whether its digest is.
 * The tree repeats its words: each distinct word and pair is hashed once, not once per occurrence.
 */
type Lexicon = {
  readonly ids: Map<string, number>
  readonly words: string[]
  readonly named: boolean[]
  readonly pairs: Map<number, boolean>
}
const lexicons = new WeakMap<ReadonlySet<string>, Lexicon>()
/** A pair's key is `first * PAIR + second`, exact while both numbers stay below `PAIR` (2^26). */
const PAIR = 2 ** 26

/**
 * The lines of `text`, counted from 1, whose words or word pairs have a digest in `digests`. A word
 * is a run of `a-z0-9` in the lowercase text; a pair is two words next to each other on one line.
 */
function namedHits(text: string, digests: ReadonlySet<string>): number[] {
  let lexicon = lexicons.get(digests)
  if (lexicon === undefined) {
    lexicon = { ids: new Map(), words: [], named: [], pairs: new Map() }
    lexicons.set(digests, lexicon)
  }
  const { ids, words, named, pairs } = lexicon
  const hits: number[] = []
  const tokens = /[a-z0-9]+|\n/g
  const lower = text.toLowerCase()
  let line = 1
  let previous = -1
  for (let match = tokens.exec(lower); match !== null; match = tokens.exec(lower)) {
    const word = match[0]
    if (word === '\n') {
      line += 1
      previous = -1
      continue
    }
    let id = ids.get(word)
    if (id === undefined) {
      id = words.length
      if (id === PAIR) throw new Error(`more than ${PAIR} distinct words`)
      ids.set(word, id)
      words.push(word)
      named.push(digests.has(sha256(word)))
    }
    if (hits.at(-1) !== line) {
      let hit = named[id] === true
      if (!hit && previous >= 0) {
        const key = previous * PAIR + id
        let pair = pairs.get(key)
        if (pair === undefined) {
          pair = digests.has(sha256(`${words[previous]} ${word}`))
          pairs.set(key, pair)
        }
        hit = pair
      }
      if (hit) hits.push(line)
    }
    previous = id
  }
  return hits
}

const CODE = ['.ts', '.tsx', '.js', '.mjs', '.py', '.pyi', '.rs']
const SKIPPED = /^(?:\.|node_modules$|dist$|target$|__pycache__$)/

/** The code files under `directory`, skipping hidden, dependency and build folders. */
function codeUnder(directory: string): string[] {
  if (!existsSync(join(root, directory))) return []
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) return SKIPPED.test(entry.name) ? [] : codeUnder(path)
    return CODE.some((extension) => entry.name.endsWith(extension)) ? [path] : []
  })
}

describe('framework names stay out of the code', () => {
  it('FR-LANG41: given a code line that names a planted framework, as a word, a word pair or inside a package name, when the scan reads it, then it reports each such line once and no other, and a pair never spans two lines', () => {
    expect(namedHits('a\nimport { Agent } from "@zorblax/core"\nb', FRAMEWORKS)).toEqual([])
    const planted = new Set([sha256('zorblax'), sha256('quux kit')])
    expect(namedHits('a\nimport { Agent } from "@zorblax/core"\nb', planted)).toEqual([2])
    expect(namedHits('// ported from Quux Kit', planted)).toEqual([1])
    expect(namedHits('zorblaxes and quux', planted)).toEqual([])
    expect(namedHits('quux\nkit\r\nQUUX-kit, zorblax zorblax\n\nzorblax', planted)).toEqual([3, 5])
  })

  it('FR-LANG41: given the digests, when the scan starts, then they name at least the sixteen frameworks the clear list holds', () => {
    expect(FRAMEWORKS.size).toBeGreaterThanOrEqual(16)
  })

  it('FR-LANG41: given every code file of typescript/, python/, rust/ and scripts/, when the scan reads them, then none names another agent framework', () => {
    const files = ['typescript', 'python', 'rust', 'scripts'].flatMap(codeUnder)
    expect(files.length).toBeGreaterThan(500)
    const found = files.flatMap((path) =>
      namedHits(readFileSync(join(root, path), 'utf8'), FRAMEWORKS).map(
        (line) => `${path}:${line}`,
      ),
    )
    expect(found).toEqual([])
  })
})
