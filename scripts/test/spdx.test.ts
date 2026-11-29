// SPDX-License-Identifier: CECILL-C
// FR-7: every source file and package manifest declares CeCILL-C.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkManifest, checkSourceHeader, scanTree } from '../lib/spdx.ts'

const HEADER = '// SPDX-License-Identifier: CECILL-C'

describe('source headers', () => {
  it('accepts the header on the first line', () => {
    expect(checkSourceHeader('a.ts', `${HEADER}\nexport {}\n`)).toBeNull()
  })

  it('accepts the header right after a shebang', () => {
    expect(checkSourceHeader('a.mjs', `#!/usr/bin/env node\n${HEADER}\n`)).toBeNull()
  })

  it('refuses a file without the header', () => {
    expect(checkSourceHeader('a.ts', 'export {}\n')).toEqual({
      path: 'a.ts',
      reason: `first line must be "${HEADER}"`,
    })
  })

  it('refuses a header that is not on the first line', () => {
    expect(checkSourceHeader('a.ts', `\n\n${HEADER}\n`)).not.toBeNull()
  })

  it('refuses another licence identifier', () => {
    expect(checkSourceHeader('a.ts', '// SPDX-License-Identifier: MIT\n')).not.toBeNull()
  })
})

describe('package manifests', () => {
  it('accepts "license": "CECILL-C"', () => {
    expect(checkManifest('package.json', '{"license":"CECILL-C"}')).toBeNull()
  })

  it('refuses a missing or different licence', () => {
    expect(checkManifest('package.json', '{}')).toEqual({
      path: 'package.json',
      reason: 'must declare "license": "CECILL-C"',
    })
    expect(checkManifest('package.json', '{"license":"MIT"}')).not.toBeNull()
  })

  it('refuses an unreadable manifest', () => {
    expect(checkManifest('package.json', '{')).not.toBeNull()
  })
})

describe('scanTree', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reports planted violations and skips dependencies, docs and build output', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-spdx-'))
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    put('package.json', '{"license":"CECILL-C"}')
    put('packages/x/package.json', '{"license":"MIT"}')
    put('packages/x/src/ok.ts', `${HEADER}\n`)
    put('packages/x/src/planted.ts', 'export {}\n')
    put('packages/x/src/view.tsx', 'export {}\n')
    put('packages/x/src/types.d.ts', 'export {}\n')
    put('packages/x/README.md', 'no header needed\n')
    put('node_modules/dep/index.js', 'module.exports = 1\n')
    put('node_modules/dep/package.json', '{"license":"MIT"}')
    put('coverage/x.js', 'x\n')
    put('dist/x.js', 'x\n')

    const violations = await scanTree(root)

    expect(violations.map((v) => v.path).sort()).toEqual([
      'packages/x/package.json',
      'packages/x/src/planted.ts',
      'packages/x/src/types.d.ts',
      'packages/x/src/view.tsx',
    ])
  })
})
