// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Rust graph rule of check-deps reads a `lugos_*` name as a crate, but for a public function
// that the crate itself declares under the name of no package, such as `lugos_router` of
// `lugos-axum` (ADR 0029, sections 5 and 9).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseRustGraph, scanRust } from '../lib/deps-rust.ts'

const GRAPH = parseRustGraph({
  packages: { '@lugos/core': { lugos: [] }, '@lugos/hitl': { lugos: [] }, '@lugos/axum': {} },
})

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('given a crate that declares a public function lugos_router, when it and its tests name it, then check-deps passes; and a use in another crate, a private function and a function named as a package fail', async () => {
  root = mkdtempSync(join(tmpdir(), 'lugos-functions-'))
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  for (const crate of ['core', 'axum']) {
    put(`rust/${crate}/Cargo.toml`, `[package]\nname = "lugos-${crate}"\n`)
  }
  put('rust/axum/src/lib.rs', 'pub use runtime::router::lugos_router;\n')
  put('rust/axum/src/runtime/router.rs', 'pub fn lugos_router() {}\n')
  put('rust/axum/tests/usage_router.rs', 'use lugos_axum::lugos_router;\n')
  expect(await scanRust(root, GRAPH)).toEqual([])

  put('rust/core/src/lib.rs', 'use lugos_router::Router;\n')
  put('rust/axum/src/runtime/desk.rs', 'fn lugos_desk() {}\npub fn lugos_hitl() {}\n')
  const refused = (from: string, to: string) =>
    `@lugos/${from} may not depend on @lugos/${to} (dependency-graph.json)`
  expect(await scanRust(root, GRAPH)).toEqual([
    {
      path: 'rust/axum/src/runtime/desk.rs',
      reason: `line 1: uses lugos_desk: ${refused('axum', 'desk')}`,
    },
    {
      path: 'rust/axum/src/runtime/desk.rs',
      reason: `line 2: uses lugos_hitl: ${refused('axum', 'hitl')}`,
    },
    {
      path: 'rust/core/src/lib.rs',
      reason: `line 1: uses lugos_router: ${refused('core', 'router')}`,
    },
  ])
})
