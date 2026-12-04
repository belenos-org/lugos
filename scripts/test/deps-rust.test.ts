// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Rust rules of check-deps (ADR 0018, sections 7 and 8): FR-LANG37, no `std::net` anywhere in
// rust/ (the text scan, the second line after Clippy's disallowed types); FR-LANG19, graph part,
// each crate's dependencies and `lugos_*` paths follow dependency-graph.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findStdNet, parseRustGraph, scanRust } from '../lib/deps-rust.ts'

const ROOT = join(import.meta.dirname, '..', '..')

const GRAPH = parseRustGraph({
  packages: {
    '@lugos/core': { lugos: [], external: [], rust: ['serde', 'serde_json', 'futures'] },
    '@lugos/testing': { lugos: ['@lugos/core'], external: [], test: [] },
    '@lugos/provider-http': {
      lugos: ['@lugos/core'],
      external: [],
      test: ['@lugos/testing'],
    },
    '@lugos/tools': { lugos: ['@lugos/core'], external: [], test: ['@lugos/testing'] },
  },
})

describe('the std::net text scan', () => {
  const lines = (source: string) =>
    findStdNet('rust/core/src/lib.rs', source).map(({ reason }) => reason.split(':')[0])

  it('finds a path through std::net, spaced or grouped in a use tree', () => {
    const source = [
      'use std::net::TcpStream;',
      'use std::{io::Read, net::TcpListener};',
      'fn f() { let _ = ::std :: net::UdpSocket::bind("127.0.0.1:0"); }',
      'use std::{',
      '    collections::HashMap,',
      '    net::{IpAddr, Ipv4Addr},',
      '};',
      '',
    ].join('\n')
    expect(lines(source)).toEqual(['line 1', 'line 2', 'line 3', 'line 4'])
  })

  it('ignores comments, documentation, strings and other paths that only share a word', () => {
    const source = [
      '//! No std::net here: the caller brings the transport.',
      '/* std::net::TcpStream */',
      'use std::{io::Read, collections::HashMap};',
      'mod net;',
      'use crate::net::Thing;',
      'const S: &str = "std::net is refused";',
      '',
    ].join('\n')
    expect(lines(source)).toEqual([])
  })
})

describe('scanRust', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-deps-rs-'))
    put('rust/Cargo.toml', '[workspace]\nmembers = ["core", "tools"]\n')
    put(
      'rust/core/Cargo.toml',
      [
        '[package]',
        'name = "lugos-core"',
        '',
        '[dependencies]',
        'serde = { version = "=1.0.229", features = ["derive"] }',
        'serde_json = "=1.0.154"',
        '',
        '[dependencies.futures]',
        'version = "=0.3.34"',
        'default-features = false',
        '',
        '[dev-dependencies]',
        'futures = { version = "=0.3.34", features = ["executor"] }',
        '',
      ].join('\n'),
    )
    put('rust/core/src/lib.rs', '//! Core.\npub mod domain;\n')
    put('rust/core/tests/acceptance_run.rs', 'use lugos_core::domain;\n')
    put(
      'rust/tools/Cargo.toml',
      [
        '[package]',
        'name = "lugos-tools"',
        '',
        '[dependencies]',
        'lugos-core = { path = "../core" }',
        '',
        '[dev-dependencies]',
        'lugos-testing = { path = "../testing" }',
        '',
      ].join('\n'),
    )
    put('rust/tools/src/lib.rs', '//! Tools.\nuse lugos_core::domain;\n')
    put(
      'rust/tools/tests/unit_registry.rs',
      'use lugos_testing::fake_model;\nuse lugos_tools::x;\n',
    )
    put('rust/target/debug/build/x/out/generated.rs', 'use std::net::TcpStream;\n')
  }

  it('FR-LANG19: given crates whose dependencies and lugos paths follow the graph, when check-deps runs, then it passes', async () => {
    plant()
    expect(await scanRust(root, GRAPH)).toEqual([])
  })

  it('FR-LANG19: given tokio in a crate’s dependencies and a crate outside its graph entry, when check-deps runs, then each fails naming the manifest and the rule', async () => {
    plant()
    const manifest = readFileSync(join(root, 'rust/tools/Cargo.toml'), 'utf8')
    put(
      'rust/tools/Cargo.toml',
      manifest.replace('[dependencies]\n', '[dependencies]\ntokio = "1"\nregex = "1"\n'),
    )
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/tools/Cargo.toml',
        reason:
          'depends on "tokio", which is on the deny-list of async runtimes and network crates (ADR 0018, section 8)',
      },
      {
        path: 'rust/tools/Cargo.toml',
        reason:
          'depends on "regex", which @lugos/tools does not list in "rust" of dependency-graph.json',
      },
    ])
  })

  it('FR-LANG19: given a use lugos_provider_http in lugos-tools, and the crate in its manifest, when check-deps runs, then each fails naming the file and the edge', async () => {
    plant()
    put('rust/tools/src/runtime/call.rs', 'use lugos_provider_http::Provider;\n')
    put(
      'rust/tools/Cargo.toml',
      '[package]\nname = "lugos-tools"\n\n[dependencies]\nlugos-core = { path = "../core" }\nlugos-provider-http = { path = "../provider-http" }\n',
    )
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/tools/Cargo.toml',
        reason:
          'depends on "lugos-provider-http": @lugos/tools may not depend on @lugos/provider-http (dependency-graph.json)',
      },
      {
        path: 'rust/tools/src/runtime/call.rs',
        reason:
          'line 1: uses lugos_provider_http: @lugos/tools may not depend on @lugos/provider-http (dependency-graph.json)',
      },
    ])
  })

  it('FR-LANG19: given a test-only crate used by a source file, and a crate folder with no graph entry, when check-deps runs, then each fails', async () => {
    plant()
    put('rust/tools/src/fake.rs', 'pub use lugos_testing::fake_model;\n')
    put('rust/mcp/Cargo.toml', '[package]\nname = "lugos-mcp"\n')
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/mcp/Cargo.toml',
        reason: 'crate folder "mcp" has no entry @lugos/mcp in dependency-graph.json',
      },
      {
        path: 'rust/tools/src/fake.rs',
        reason:
          'line 1: uses lugos_testing: @lugos/tools may not depend on @lugos/testing (dependency-graph.json)',
      },
    ])
  })

  it('FR-LANG37: given std::net::TcpStream in a Rust test and std::net in a source, when the no-network check runs, then each fails naming the file', async () => {
    plant()
    put('rust/core/tests/unit_net.rs', 'use std::net::TcpStream;\n')
    put('rust/core/src/domain.rs', '//! Domain.\nuse std::{net::UdpSocket};\n')
    expect(await scanRust(root, GRAPH)).toEqual([
      {
        path: 'rust/core/src/domain.rs',
        reason:
          'line 2: uses std::net: no network in rust/; the caller brings the HttpTransport (ADR 0018, section 7)',
      },
      {
        path: 'rust/core/tests/unit_net.rs',
        reason:
          'line 1: uses std::net: no network in rust/; the caller brings the HttpTransport (ADR 0018, section 7)',
      },
    ])
  })

  it('FR-LANG19: given the repository, when check-deps runs, then the real Rust tree passes', async () => {
    const graph = parseRustGraph(
      JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8')),
    )
    expect(graph['@lugos/core']?.rust).toEqual(['serde', 'serde_json', 'futures'])
    expect(await scanRust(ROOT, graph)).toEqual([])
  })
})
