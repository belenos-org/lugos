// SPDX-License-Identifier: CECILL-C
// FR-K5: committed cassettes are scanned for key-like strings.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkCassettes } from '../lib/cassettes.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const write = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

describe('cassette secret scan', () => {
  it('FR-K5: given a committed cassette containing a key-like string, when check runs, then it fails and names the file', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-scan-'))
    write('packages/p/test/cassettes/clean.json', '{\n  "body": "hello"\n}\n')
    write(
      'packages/p/test/cassettes/chat/leak.json',
      '{\n  "body": "hello",\n  "key": "sk-live0123456789abcdefXYZ"\n}\n',
    )
    write('packages/p/test/fixtures/other.json', '{"key": "sk-live0123456789abcdefXYZ"}')

    expect(await checkCassettes(root)).toEqual([
      { path: 'packages/p/test/cassettes/chat/leak.json', lines: [3] },
    ])
  })

  it('passes when there is no cassette folder', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-scan-'))
    write('packages/p/package.json', '{}')
    expect(await checkCassettes(root)).toEqual([])
  })
})
