// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-7: every source file and package manifest declares CeCILL-C; every source file names its
// copyright holders, and every package ships the licence texts (lugos-8hx).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  addCopyright,
  checkLicenceCopies,
  checkManifest,
  checkSourceFile,
  checkSourceHeader,
  copyrightTree,
  ignoredPaths,
  scanTree,
} from '../lib/spdx.ts'

const HEADER = '// SPDX-License-Identifier: CECILL-C'
const COPYRIGHT = '// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors'
const FULL = `${COPYRIGHT}\n${HEADER}`

let root = ''
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})
const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

describe('source headers', () => {
  it('accepts the header on the first line', () => {
    expect(checkSourceHeader('a.ts', `${HEADER}\nexport {}\n`)).toBeNull()
  })

  it('accepts the header right after a shebang', () => {
    expect(checkSourceHeader('a.mjs', `#!/usr/bin/env node\n${HEADER}\n`)).toBeNull()
  })

  it('accepts the header right after the copyright line, as tsc emits it', () => {
    expect(checkSourceHeader('a.js', `${FULL}\nexport {}\n`)).toBeNull()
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

describe('source files', () => {
  it('accepts the copyright line followed by the licence line', () => {
    expect(checkSourceFile('a.ts', `${FULL}\nexport {}\n`)).toBeNull()
  })

  it('accepts both lines right after a shebang', () => {
    expect(checkSourceFile('a.ts', `#!/usr/bin/env bun\n${FULL}\n`)).toBeNull()
  })

  it('refuses a file with the licence line only', () => {
    expect(checkSourceFile('a.ts', `${HEADER}\nexport {}\n`)).toEqual({
      path: 'a.ts',
      reason: `must start with "${COPYRIGHT}" then "${HEADER}"`,
    })
  })

  it('refuses the two lines in the other order', () => {
    expect(checkSourceFile('a.ts', `${HEADER}\n${COPYRIGHT}\n`)).not.toBeNull()
  })

  it('refuses another copyright holder or licence', () => {
    expect(
      checkSourceFile('a.ts', `// SPDX-FileCopyrightText: 2026 Someone\n${HEADER}\n`),
    ).not.toBeNull()
    expect(
      checkSourceFile('a.ts', `${COPYRIGHT}\n// SPDX-License-Identifier: MIT\n`),
    ).not.toBeNull()
  })
})

describe('addCopyright', () => {
  it('inserts the copyright line above the licence line', () => {
    expect(addCopyright(`${HEADER}\nexport {}\n`)).toBe(`${FULL}\nexport {}\n`)
  })

  it('keeps a shebang first', () => {
    expect(addCopyright(`#!/usr/bin/env bun\n${HEADER}\nx\n`)).toBe(
      `#!/usr/bin/env bun\n${FULL}\nx\n`,
    )
  })

  it('writes both lines on a file that has neither', () => {
    expect(addCopyright('export {}\n')).toBe(`${FULL}\nexport {}\n`)
  })

  it('is idempotent', () => {
    expect(addCopyright(`${FULL}\nexport {}\n`)).toBe(`${FULL}\nexport {}\n`)
  })

  it('produces content that checkSourceFile accepts', () => {
    for (const content of [`${HEADER}\n`, '#!/bin/sh\nx\n', '', `${FULL}\n`]) {
      expect(checkSourceFile('a.ts', addCopyright(content))).toBeNull()
    }
  })
})

describe('copyrightTree', () => {
  it('stamps every file scanTree checks, and only those, then scanTree is clean', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-copyright-'))
    put('package.json', '{"license":"CECILL-C"}')
    put('scripts/run.ts', `#!/usr/bin/env bun\n${HEADER}\n`)
    put('packages/x/src/a.ts', `${HEADER}\nexport {}\n`)
    put('packages/x/src/done.ts', `${FULL}\n`)
    put('packages/x/README.md', 'text\n')
    put('node_modules/dep/index.js', 'module.exports = 1\n')

    expect(await copyrightTree(root)).toEqual(['packages/x/src/a.ts', 'scripts/run.ts'])
    expect(await scanTree(root)).toEqual([])
    expect(await copyrightTree(root)).toEqual([])
    expect(readFileSync(join(root, 'packages/x/README.md'), 'utf8')).toBe('text\n')
    expect(readFileSync(join(root, 'node_modules/dep/index.js'), 'utf8')).toBe(
      'module.exports = 1\n',
    )
  })
})

describe('files git ignores', () => {
  it('skips the ignored files and folders the host git listed, and only those', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-ignored-'))
    put('docs/context/local/try.ts', 'export {}\n')
    put('docs/context/local/deeper/run.mjs', 'export {}\n')
    put('private.ts', 'export {}\n')
    put('kept.ts', 'export {}\n')
    put('docs/context/locally.ts', 'export {}\n')
    const all = ['docs/context/local/deeper/run.mjs', 'docs/context/local/try.ts']
    const reported = async (ignored?: readonly string[]) =>
      (await scanTree(root, ignored)).map(({ path }) => path)

    expect(await reported()).toEqual([...all, 'docs/context/locally.ts', 'kept.ts', 'private.ts'])
    expect(await reported(['docs/context/local/', 'private.ts'])).toEqual([
      'docs/context/locally.ts',
      'kept.ts',
    ])
  })

  it('never opens an ignored folder, so an unreadable one, such as another container worktree, does not stop the scan (red only for a non-root user, who cannot read it)', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-ignored-'))
    put('.claude/worktrees/other/src.ts', 'export {}\n')
    put('kept.ts', 'export {}\n')
    chmodSync(join(root, '.claude/worktrees'), 0o000)
    try {
      expect((await scanTree(root, ['.claude/worktrees/'])).map(({ path }) => path)).toEqual([
        'kept.ts',
      ])
    } finally {
      chmodSync(join(root, '.claude/worktrees'), 0o755)
    }
  })

  it('reads the list the host git wrote, one path per line, blank lines ignored', () => {
    expect(ignoredPaths(undefined)).toEqual([])
    expect(ignoredPaths('docs/context/local/\n\nnode_modules/\n.env\n')).toEqual([
      'docs/context/local/',
      'node_modules/',
      '.env',
    ])
  })
})

describe('licence copies (lugos-8hx)', () => {
  const MANIFEST = '{"license":"CECILL-C","files":["dist","README.md","LICENSE","LICENSE.fr"]}'

  it('accepts packages that ship byte-identical copies of both licence texts', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licence-'))
    put('LICENSE', 'english\n')
    put('LICENSE.fr', 'français\n')
    put('packages/a/package.json', MANIFEST)
    put('packages/a/LICENSE', 'english\n')
    put('packages/a/LICENSE.fr', 'français\n')
    put('packages/notes/README.md', 'not a package\n')

    expect(await checkLicenceCopies(root)).toEqual([])
  })

  it('names a missing copy, a differing copy and a manifest that does not pack them', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licence-'))
    put('LICENSE', 'english\n')
    put('LICENSE.fr', 'français\n')
    put('packages/a/package.json', MANIFEST)
    put('packages/a/LICENSE', 'english\n')
    put('packages/b/package.json', MANIFEST)
    put('packages/b/LICENSE', 'english, edited\n')
    put('packages/b/LICENSE.fr', 'français\n')
    put('packages/c/package.json', '{"license":"CECILL-C","files":["dist"]}')
    put('packages/c/LICENSE', 'english\n')
    put('packages/c/LICENSE.fr', 'français\n')

    expect(await checkLicenceCopies(root)).toEqual([
      { path: 'packages/a/LICENSE.fr', reason: 'is missing: copy LICENSE.fr from the root' },
      { path: 'packages/b/LICENSE', reason: 'differs from the root LICENSE: copy it again' },
      { path: 'packages/c/package.json', reason: '"files" must list "LICENSE" and "LICENSE.fr"' },
    ])
  })

  it('names a missing root text', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licence-'))
    put('LICENSE', 'english\n')

    expect(await checkLicenceCopies(root)).toEqual([
      { path: 'LICENSE.fr', reason: 'is missing at the root' },
    ])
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
  it('reports planted violations and skips dependencies, docs and build output', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-spdx-'))
    put('package.json', '{"license":"CECILL-C"}')
    put('packages/x/package.json', '{"license":"MIT"}')
    put('packages/x/src/ok.ts', `${FULL}\n`)
    put('packages/x/src/planted.ts', 'export {}\n')
    put('packages/x/src/licence-only.ts', `${HEADER}\n`)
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
      'packages/x/src/licence-only.ts',
      'packages/x/src/planted.ts',
      'packages/x/src/types.d.ts',
      'packages/x/src/view.tsx',
    ])
  })
})
