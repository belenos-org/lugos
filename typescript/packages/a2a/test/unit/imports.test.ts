// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// NFR-4 of M7 (ADR 0011, section 6): the source imports only the SDK's client, root and errors
// entries, lugos's core and its own modules, and no `node:*` module.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('../../src', import.meta.url))
const ALLOWED = ['@a2a-js/sdk', '@a2a-js/sdk/client', '@a2a-js/sdk/errors', '@lugos/core']

/** Every `.ts` file under `dir`. */
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : entry.name.endsWith('.ts')
        ? [join(dir, entry.name)]
        : [],
  )

/** The specifiers of the static `import … from` / `export … from` and dynamic `import()` forms. */
const specifiers = (text: string): string[] =>
  [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].flatMap(([, specifier]) =>
    specifier === undefined ? [] : [specifier],
  )

describe('the source’s imports', () => {
  it('carries NFR-4 of M7: imports only @a2a-js/sdk/client, @a2a-js/sdk and @a2a-js/sdk/errors outside lugos, and no node:* module', () => {
    const files = sources(SRC)
    expect(files.length).toBeGreaterThan(1)
    const outside = files.flatMap((file) =>
      specifiers(readFileSync(file, 'utf8'))
        .filter((specifier) => !specifier.startsWith('.'))
        .map((specifier) => [file.slice(SRC.length + 1), specifier]),
    )
    expect(outside.length).toBeGreaterThan(0)
    for (const [file, specifier] of outside) {
      expect(ALLOWED, `${file} imports ${specifier}`).toContain(specifier)
    }
  })

  it('carries NFR-4 of M7: reads every import form, so a node:* import or a server entry would be caught', () => {
    const planted = [
      "import { readFile } from 'node:fs/promises'",
      "export { x } from '@a2a-js/sdk/server'",
      "const m = await import('@a2a-js/sdk/server/express')",
      'import "node:process"',
    ].join('\n')
    expect(specifiers(planted)).toEqual([
      'node:fs/promises',
      '@a2a-js/sdk/server',
      '@a2a-js/sdk/server/express',
      'node:process',
    ])
  })
})
