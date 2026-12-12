// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Rust graph rule of check-deps reads a `lugos_*` name as a crate only where Rust does: first in
// a path or in a `use` tree, or after `extern crate`. Any other item may bear such a name, as
// `lugos_router` of `lugos-axum` does (ADR 0029, sections 5 and 11, Q7 as amended).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseRustGraph, scanRust } from '../lib/deps-rust.ts'

const GRAPH = parseRustGraph({
  packages: {
    '@lugos/core': { lugos: [] },
    '@lugos/hitl': { lugos: [] },
    '@lugos/axum': { lugos: ['@lugos/core'] },
    '@lugos/app': { lugos: ['@lugos/axum'] },
  },
})

describe('the crates a Rust source names', () => {
  let root = ''
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lugos-functions-'))
    for (const crate of ['core', 'axum', 'app']) {
      put(`rust/${crate}/Cargo.toml`, `[package]\nname = "lugos-${crate}"\n`)
    }
    put('rust/axum/src/lib.rs', 'pub use runtime::router::lugos_router;\n')
    put('rust/axum/src/runtime/router.rs', 'pub fn lugos_router<T>() {}\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('given a function lugos_router, when its crate, its tests and a crate that may depend on it name it, then check-deps passes', async () => {
    put(
      'rust/axum/tests/usage_router.rs',
      'use lugos_axum::{self, lugos_router};\nfn f() { lugos_router::<u8>(); lugos_axum::lugos_router::<u8>(); }\n',
    )
    put('rust/app/src/lib.rs', 'pub use lugos_axum::lugos_router;\n')
    expect(await scanRust(root, GRAPH)).toEqual([])
  })

  it.each([
    ['a private function', 'fn lugos_desk() {}\nfn f() { lugos_desk() }\n'],
    ['a function named as a package', 'pub fn lugos_hitl() {}\nfn f() { lugos_hitl() }\n'],
    ['a macro', 'macro_rules! lugos_log { () => { () } }\nfn f() { lugos_log!() }\n'],
    ['a type', 'pub type lugos_handle = u8;\n'],
    ['a variable', 'fn f() -> u8 { let lugos_run = 1; lugos_run }\n'],
    ['an alias', 'use std::fmt as lugos_fmt;\n'],
    [
      'a module inside a path',
      'use crate::{a, lugos_inner::X};\nfn f() { crate::lugos_inner::g() }\n',
    ],
  ])('given %s, when check-deps runs, then its name is no crate', async (_, source) => {
    put('rust/axum/src/runtime/desk.rs', source)
    expect(await scanRust(root, GRAPH)).toEqual([])
  })

  it.each([
    ['a path', 'fn f() { lugos_hitl::make() }'],
    ['a spaced path', 'fn f() { lugos_hitl :: make() }'],
    ['a global path returned', 'fn f() -> ::lugos_hitl::Thing { g() }'],
    ['a global path in a match arm', 'fn f() { match x { _ => ::lugos_hitl::make() } }'],
    ['a global path after a keyword', 'impl ::lugos_hitl::Port for X {}'],
    ['a qualified path', 'fn f() { <lugos_hitl::Thing as Default>::default() }'],
    ['a use', 'pub use lugos_hitl::Thing;'],
    ['a bare use', 'use lugos_hitl;'],
    ['a renamed use', 'use lugos_hitl as h;'],
    ['a global use', 'use ::lugos_hitl::*;'],
    ['a use tree', 'use {std::{fmt, io}, ::lugos_hitl::{Thing, make}};'],
    ['an extern crate', 'extern crate lugos_hitl as h;'],
  ])(
    'given %s through a crate outside the graph, when check-deps runs, then it fails naming the line',
    async (_, source) => {
      put('rust/axum/src/runtime/desk.rs', `\n${source}\n`)
      expect(await scanRust(root, GRAPH)).toEqual([
        {
          path: 'rust/axum/src/runtime/desk.rs',
          reason:
            'line 2: uses lugos_hitl: @lugos/axum may not depend on @lugos/hitl (dependency-graph.json)',
        },
      ])
    },
  )

  it('given a foreign crate that bears the name of the function, when the crate of that function uses it, then check-deps fails', async () => {
    put('rust/axum/src/runtime/desk.rs', 'use lugos_router::Thing;\n')
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/axum/src/runtime/desk.rs',
        reason:
          'line 1: uses lugos_router: @lugos/axum may not depend on @lugos/router (dependency-graph.json)',
      },
    ])
  })
})
