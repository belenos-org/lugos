// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The in-crate architecture rules of check-deps for Rust (ADR 0018, section 8: "the same edges,
// layers, purity and ambient-file rules"), mirroring the TypeScript rules of ADR 0003, section 1:
// a file directly under src/ is lib.rs; a layer file uses only its own layer or inner ones, through
// `crate::` or `super::` paths; a pure layer uses no async, time, randomness or I/O; in the runtime,
// only the files listed in `ambient` read the clock or randomness; no utils or helpers module.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseRustGraph, scanRust } from '../lib/deps-rust.ts'

const ROOT = join(import.meta.dirname, '..', '..')

const GRAPH = parseRustGraph({
  packages: {
    '@lugos/core': {
      lugos: [],
      external: [],
      rust: ['serde', 'serde_json', 'futures'],
      layers: ['domain', 'ports', 'runtime'],
      pure: ['domain'],
      ambient: ['runtime/clock.ts', 'runtime/ids.ts'],
    },
    '@lugos/testing': { lugos: ['@lugos/core'], external: [] },
  },
})

describe('the layer, purity and ambient-file rules of a Rust crate', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  /** A crate whose layers, purity and ambient files follow the graph. */
  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-deps-rs-layers-'))
    put('rust/core/Cargo.toml', '[package]\nname = "lugos-core"\n')
    put('rust/core/src/lib.rs', '//! Core.\nmod domain;\nmod ports;\nmod runtime;\n')
    put(
      'rust/core/src/domain/mod.rs',
      '//! Domain.\npub(crate) mod events;\npub(crate) mod usage;\n',
    )
    put(
      'rust/core/src/domain/events.rs',
      [
        '//! Events; std::time and SystemTime in a comment are not code.',
        'use super::usage::Usage;',
        'use crate::domain::usage;',
        'use std::fmt;',
        'pub struct UpdateInstant;',
        'const S: &str = "async SystemTime crate::runtime";',
        '',
      ].join('\n'),
    )
    put('rust/core/src/domain/usage.rs', '//! Usage.\npub struct Usage;\n')
    put(
      'rust/core/src/domain/tests.rs',
      'use futures::executor::block_on;\nasync fn f() {}\n#[test]\nfn t() { block_on(f()) }\n',
    )
    put(
      'rust/core/src/ports/model.rs',
      "use crate::domain::{events, usage::Usage};\nuse futures::stream::BoxStream;\npub trait ModelPort { fn f(&self) -> BoxStream<'static, Usage>; }\n",
    )
    put(
      'rust/core/src/runtime/agent.rs',
      'use super::ids::RandomIds;\nuse crate::{domain::events, ports::model::ModelPort};\npub async fn run() {}\n',
    )
    put(
      'rust/core/src/runtime/ids.rs',
      'use std::collections::hash_map::RandomState;\npub struct RandomIds(RandomState);\n',
    )
    put(
      'rust/core/src/runtime/clock.rs',
      'use std::time::{SystemTime, UNIX_EPOCH};\npub fn now() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0) }\n',
    )
    put('rust/core/tests/unit_run.rs', 'use std::time::Instant;\nuse lugos_core::Usage;\n')
    put(
      'rust/testing/Cargo.toml',
      '[package]\nname = "lugos-testing"\n\n[dependencies]\nlugos-core = { path = "../core" }\n',
    )
    put('rust/testing/src/lib.rs', '//! Testing.\nmod canonical;\n')
    put('rust/testing/src/canonical.rs', 'use std::time::Instant;\n')
  }

  it('given a crate whose files follow its layers, purity and ambient files, when check-deps runs, then it passes', async () => {
    plant()
    expect(await scanRust(root, GRAPH)).toEqual([])
  })

  it('given a domain file using the runtime and a ports file using the runtime, through crate and super paths, when check-deps runs, then each fails naming the file, the line and the rule', async () => {
    plant()
    put(
      'rust/core/src/domain/usage.rs',
      [
        '//! Usage.',
        'use crate::runtime::agent;',
        'use super::super::ports::model::ModelPort;',
        'use crate::{domain::events, ports::model};',
        'pub struct Usage;',
        '',
      ].join('\n'),
    )
    put('rust/core/src/ports/clock.rs', 'pub fn f() { crate::runtime::clock::now(); }\n')
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/core/src/domain/usage.rs',
        reason: 'line 2: uses crate::runtime, but layer domain may use only domain (rule: layers)',
      },
      {
        path: 'rust/core/src/domain/usage.rs',
        reason: 'line 3: uses crate::ports, but layer domain may use only domain (rule: layers)',
      },
      {
        path: 'rust/core/src/domain/usage.rs',
        reason: 'line 4: uses crate::ports, but layer domain may use only domain (rule: layers)',
      },
      {
        path: 'rust/core/src/ports/clock.rs',
        reason:
          'line 1: uses crate::runtime, but layer ports may use only domain, ports (rule: layers)',
      },
    ])
  })

  it('given a layer file using the crate root, a file directly under src/ other than lib.rs, a file in no layer and a helpers module, when check-deps runs, then each fails', async () => {
    plant()
    put('rust/core/src/domain/usage.rs', 'use crate::AgentEvent;\npub struct Usage;\n')
    put('rust/core/src/agent.rs', '//! Agent.\n')
    put('rust/core/src/shell/loop.rs', '//! Loop.\n')
    put('rust/core/src/runtime/helpers.rs', '//! Helpers.\n')
    put('rust/testing/src/utils/mod.rs', '//! Utils.\n')
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/core/src/agent.rs',
        reason: 'is directly under src/ but is not lib.rs (rule: layers)',
      },
      {
        path: 'rust/core/src/domain/usage.rs',
        reason:
          'line 1: uses crate::AgentEvent, but layer domain may use only domain (rule: layers)',
      },
      {
        path: 'rust/core/src/runtime/helpers.rs',
        reason: 'is a utils or helpers module (rule: module names)',
      },
      {
        path: 'rust/core/src/shell/loop.rs',
        reason: 'is in no layer folder (domain, ports, runtime) (rule: layers)',
      },
      {
        path: 'rust/testing/src/utils/mod.rs',
        reason: 'is a utils or helpers module (rule: module names)',
      },
    ])
  })

  it('given each forbidden name in the pure layer, and a name that merely contains one, when check-deps runs, then each fails naming the file, the line and the name', async () => {
    plant()
    put(
      'rust/core/src/domain/usage.rs',
      [
        'pub async fn a() {}',
        'pub fn b(f: impl std::future::Future) { let _ = f; }',
        'use futures::stream::BoxStream;',
        'pub fn c() { let _ = std::time::SystemTime::now(); }',
        'pub fn d() { let _ = Instant::now(); }',
        'use std::collections::hash_map::RandomState;',
        'pub fn e() { let _ = std::fs::read("x"); }',
        'pub fn f() { let _ = std::env::var("X"); }',
        'pub fn g() { std::thread::yield_now(); }',
        'pub fn h() { std::process::exit(0); }',
        'pub fn i() { let _ = x.await; }',
        'pub struct UpdateInstant;',
        '',
      ].join('\n'),
    )
    const found = (await scanRust(root, GRAPH)).map(({ path, reason }) => `${path} ${reason}`)
    const pure = (line: number, name: string) =>
      `rust/core/src/domain/usage.rs line ${line}: uses ${name}, forbidden in the pure layer domain (rule: purity)`
    expect(found).toEqual([
      pure(1, 'async'),
      pure(2, 'Future'),
      pure(3, 'futures'),
      pure(4, 'std::time'),
      pure(4, 'SystemTime'),
      pure(5, 'Instant'),
      pure(6, 'RandomState'),
      pure(7, 'std::fs'),
      pure(8, 'std::env'),
      pure(9, 'std::thread'),
      pure(10, 'std::process'),
      pure(11, 'await'),
    ])
  })

  it('given the clock or randomness read in a runtime file outside the ambient files, when check-deps runs, then each fails naming the file and the rule', async () => {
    plant()
    put(
      'rust/core/src/runtime/agent.rs',
      [
        'use std::time::{SystemTime, UNIX_EPOCH};',
        'pub fn started() { let _ = std::time::Instant::now(); }',
        'pub fn seed() -> std::collections::hash_map::RandomState { Default::default() }',
        '',
      ].join('\n'),
    )
    const ambient = (line: number, name: string) => ({
      path: 'rust/core/src/runtime/agent.rs',
      reason: `line ${line}: uses ${name} in the runtime outside the Clock and IdGen implementations (rule: ambient time and randomness)`,
    })
    expect(await scanRust(root, GRAPH)).toEqual([
      ambient(1, 'SystemTime'),
      ambient(1, 'UNIX_EPOCH'),
      ambient(2, 'Instant'),
      ambient(3, 'RandomState'),
    ])
  })

  it('given the repository, when check-deps runs, then the real Rust tree follows the layers, purity and ambient files of the graph', async () => {
    const graph = parseRustGraph(
      JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8')),
    )
    expect(graph['@lugos/core']).toMatchObject({
      layers: ['domain', 'ports', 'runtime'],
      pure: ['domain'],
      ambient: ['runtime/clock.ts', 'runtime/ids.ts'],
    })
    expect(await scanRust(ROOT, graph)).toEqual([])
  })
})
