// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// ADR 0023 (decisions, 9 Dec, "Maintainer: ADR 0023 approved"): every port manifest declares the
// conformance pin it follows, and docs/compatibility.md is the generated matrix of the languages.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cargoReferenceProblems,
  compatibilityMarkdown,
  pyprojectReferenceProblems,
  readCompatibility,
  wheelReferenceProblems,
  withReference,
} from '../lib/compatibility.ts'

const ROOT = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const PIN = JSON.parse(read('conformance/pin.json')).commit as string
const URL = (pin: string) => `https://github.com/belenos-org/lugos/tree/${pin}/conformance`

describe('the reference pin each port declares', () => {
  it('accepts a crate manifest whose [package.metadata.lugos] reference is the pin', () => {
    const manifest = `[package]\nname = "lugos-core"\n\n[package.metadata.lugos]\nreference = "a912c290"\n`
    expect(cargoReferenceProblems('core/Cargo.toml', manifest, 'a912c290')).toEqual([])
  })

  it('names a crate manifest with no reference, or another one', () => {
    expect(
      cargoReferenceProblems('core/Cargo.toml', '[package]\nname = "x"\n', 'a912c290'),
    ).toEqual(['core/Cargo.toml: declares no [package.metadata.lugos] reference (ADR 0023)'])
    const stale = `[package]\n\n[package.metadata.lugos]\nreference = "6d6eaf7e"\n\n[dependencies]\n`
    expect(cargoReferenceProblems('core/Cargo.toml', stale, 'a912c290')).toEqual([
      'core/Cargo.toml: follows reference 6d6eaf7e, but conformance/pin.json names a912c290',
    ])
  })

  it('accepts a pyproject whose Conformance URL names the pin, and names a missing or stale one', () => {
    const urls = (pin: string) =>
      `[project]\nname = "x"\n\n[project.urls]\nConformance = "${URL(pin)}"\n`
    expect(pyprojectReferenceProblems('p.toml', urls('a912c290'), 'a912c290')).toEqual([])
    expect(pyprojectReferenceProblems('p.toml', urls('6d6eaf7e'), 'a912c290')).toEqual([
      `p.toml: [project.urls] Conformance is not "${URL('a912c290')}"`,
    ])
    expect(pyprojectReferenceProblems('p.toml', '[project.urls]\n', 'a912c290')).toEqual([
      `p.toml: [project.urls] Conformance is not "${URL('a912c290')}"`,
    ])
  })

  it('finds the pin in every crate and every Python distribution of the tree', () => {
    const problems = [
      ...readdirSync(join(ROOT, 'rust'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== 'api' && entry.name !== 'target')
        .filter((entry) => readdirSync(join(ROOT, 'rust', entry.name)).includes('Cargo.toml'))
        .flatMap((entry) => {
          const path = `rust/${entry.name}/Cargo.toml`
          return cargoReferenceProblems(path, read(path), PIN)
        }),
      ...readdirSync(join(ROOT, 'python'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .filter((entry) => readdirSync(join(ROOT, 'python', entry.name)).includes('pyproject.toml'))
        .flatMap((entry) => {
          const path = `python/${entry.name}/pyproject.toml`
          return pyprojectReferenceProblems(path, read(path), PIN)
        }),
    ]
    expect(problems).toEqual([])
  })
})

describe('the reference a built wheel carries', () => {
  it('reads it from the Project-URL that [project.urls] Conformance becomes', () => {
    const metadata = (pin: string) => `Name: lugos-core\nProject-URL: Conformance, ${URL(pin)}\n`
    expect(wheelReferenceProblems('w.whl', metadata('a912c290'), 'a912c290')).toEqual([])
    expect(wheelReferenceProblems('w.whl', metadata('6d6eaf7e'), 'a912c290')).toEqual([
      `w.whl: METADATA lacks Project-URL: Conformance, ${URL('a912c290')}`,
    ])
  })
})

describe('withReference', () => {
  it('moves a declared reference to a new pin, in a crate manifest and in a pyproject', () => {
    const crate = `[package]\n\n[package.metadata.lugos]\nreference = "6d6eaf7e"\n`
    expect(
      cargoReferenceProblems('c', withReference('cargo', crate, 'a912c290'), 'a912c290'),
    ).toEqual([])
    const project = `[project.urls]\nConformance = "${URL('6d6eaf7e')}"\nIssues = "x"\n`
    const moved = withReference('python', project, 'a912c290')
    expect(pyprojectReferenceProblems('p', moved, 'a912c290')).toEqual([])
    expect(moved).toContain('Issues = "x"')
  })
})

describe('docs/compatibility.md', () => {
  it('writes one row per language with its version, pin, parity and divergences', () => {
    const text = compatibilityMarkdown('a912c290', '0.9.0', [
      {
        language: 'Python',
        version: '0.1.0',
        registry: 'PyPI',
        ported: 827,
        total: 831,
        divergences: ['D-2', 'D-12'],
      },
      {
        language: 'Rust',
        version: '0.1.1',
        registry: 'crates.io',
        ported: 796,
        total: 831,
        divergences: [],
      },
    ])
    expect(text).toContain('| TypeScript (reference) | 0.9.0 | npm | itself | — | — |')
    expect(text).toContain('| Python | 0.1.0 | PyPI | `a912c290` | 827 of 831 | D-2, D-12 |')
    expect(text).toContain('| Rust | 0.1.1 | crates.io | `a912c290` | 796 of 831 | none |')
    expect(text).toMatch(/generated by `bun scripts\/compatibility\.ts --write`/)
  })

  // M20 T10 (lugos-b1o): a published release keeps the pin it was built at, which ADR 0023
  // records (its artifacts predate the declaration); a pin move changes only unreleased rows.
  it('shows for a published release the pin it was built at, not the current pin, at any pin', async () => {
    const text = compatibilityMarkdown('311895a3', '0.9.0', [
      {
        language: 'Python',
        version: '0.1.0',
        registry: 'PyPI',
        follows: '91128970',
        ported: 966,
        total: 972,
        divergences: [],
      },
      {
        language: 'Rust',
        version: '0.2.0',
        registry: 'crates.io',
        ported: 796,
        total: 831,
        divergences: [],
      },
    ])
    expect(text).toContain('| Python | 0.1.0 | PyPI | `91128970` | 966 of 972 | none |')
    expect(text).toContain('| Rust | 0.2.0 | crates.io | `311895a3` | 796 of 831 | none |')

    const root = mkdtempSync(join(tmpdir(), 'lugos-compat-'))
    try {
      for (const path of [
        'conformance/parity',
        'conformance/corpus',
        'typescript/packages/core/package.json',
        'python/core/pyproject.toml',
        'rust/Cargo.toml',
      ]) {
        cpSync(join(ROOT, path), join(root, path), { recursive: true })
      }
      for (const pin of [PIN, 'ffffffff']) {
        writeFileSync(join(root, 'conformance/pin.json'), JSON.stringify({ commit: pin }))
        const rows = (await readCompatibility(root))
          .split('\n')
          .filter((line) => /^\| (?:Python|Rust) \| 0\.1\.[01] \|/.test(line))
          .map((line) => line.split(' | ').slice(0, 4).join(' | '))
        expect(rows).toEqual([
          '| Python | 0.1.0 | PyPI | `91128970`',
          '| Rust | 0.1.1 | crates.io | `a912c290`',
        ])
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is the matrix the generator writes for the tree', async () => {
    expect(read('docs/compatibility.md')).toBe(await readCompatibility(ROOT))
  })
})
