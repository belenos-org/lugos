// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-9tm.12 (findings SDK-04, coherence-rs-02, coherence-py-01, coherence-py-02, packaging-rs-03,
// packaging-py-01, packaging-py-06, SDK-10 and packaging-ts-01 of the 11 December review): after a
// release the tree's version is no longer a published one, Python's lugos-* floors start at the
// tree's own version, the Rust install takes every lugos crate from one source, each port keeps a
// changelog naming its pin and parity counts, the Rust release step runs cargo-semver-checks, and
// a release-mode preflight refuses a version that is already published.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compatibilityMarkdown, readCompatibility } from '../lib/compatibility.ts'
import { RELEASES } from '../lib/corpus.ts'
import { parseParityMap } from '../lib/parity.ts'
import { pyprojectMetadataProblems } from '../lib/py-metadata.ts'
import { preflightProblems } from '../lib/release-preflight.ts'

const ROOT = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const PIN = JSON.parse(read('conformance/pin.json')).commit as string
const released = (language: string) =>
  RELEASES.filter((release) => release.language === language).map((release) => release.version)

const members = (language: 'python' | 'rust'): string[] => {
  const manifest = read(language === 'python' ? 'python/pyproject.toml' : 'rust/Cargo.toml')
  const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '')
}
const pythonVersion = (directory: string) =>
  /^version\s*=\s*"([^"]+)"/m.exec(read(`python/${directory}/pyproject.toml`))?.[1] ?? ''
const rustVersion = () =>
  /\[workspace\.package\]\nversion\s*=\s*"([^"]+)"/.exec(read('rust/Cargo.toml'))?.[1] ?? ''

describe('the versions after a release', () => {
  it('the Python distributions move in lockstep, and every crate requires its siblings at the workspace version', () => {
    expect(new Set(members('python').map(pythonVersion)).size).toBe(1)
    const rust = rustVersion()
    for (const crate of members('rust')) {
      const manifest = read(`rust/${crate}/Cargo.toml`)
      for (const [, name, version] of manifest.matchAll(
        /^(lugos-[a-z0-9-]+) = \{[^}]*version = "([^"]+)"/gm,
      )) {
        expect(`${crate} requires ${name} ${version}`).toBe(`${crate} requires ${name} ${rust}`)
      }
    }
  })

  // Allowed on 11 Dec (decisions, "Maintainer: lugos-9tm.12 version window and lugos-9tm.18 Rust
  // testing tripwire"): scripts/test/sbom-ports.test.ts reads both versions from the manifests.
  it('the tree carries no version a Python or Rust release already published, but the next pre-release, which its changelog opens on', () => {
    const tree = { python: pythonVersion('core'), rust: rustVersion() }
    const preRelease = { python: /^\d+\.\d+\.\d+\.dev\d+$/, rust: /^\d+\.\d+\.\d+-dev$/ }
    for (const language of ['python', 'rust'] as const) {
      const version = tree[language]
      const headings = [...read(`${language}/CHANGELOG.md`).matchAll(/^## (\S+) \(/gm)].map(
        ([, heading]) => heading,
      )
      const published = new Set([...released(language), ...headings.slice(1)])
      expect(version).toMatch(preRelease[language])
      expect(published.has(version) ? `${language} ${version} is already published` : '').toBe('')
      expect(headings[0]).toBe(version)
    }
  })

  it('compatibility.md keeps the row of a release the tree has moved past, with its pin, beside the pre-release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lugos-release-'))
    try {
      for (const path of [
        'conformance',
        'typescript/packages/core/package.json',
        'python/core/pyproject.toml',
        'rust/Cargo.toml',
      ]) {
        cpSync(join(ROOT, path), join(root, path), { recursive: true })
      }
      const cargo = join(root, 'rust/Cargo.toml')
      writeFileSync(
        cargo,
        readFileSync(cargo, 'utf8').replace(
          /(\[workspace\.package\]\nversion = ")[^"]+/,
          '$10.2.0-dev',
        ),
      )
      const rows = (await readCompatibility(root))
        .split('\n')
        .filter((line) => line.startsWith('| Rust |'))
        .map((line) => line.split(' | ').slice(0, 4).join(' | '))
      expect(rows).toEqual([
        '| Rust | 0.1.1 | crates.io | `a912c290`',
        `| Rust | 0.2.0-dev | none yet (crates.io at release) | \`${PIN}\``,
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a Python lugos-* requirement starts at the distribution’s own version', () => {
    const pyproject = (version: string, requirement: string) =>
      [
        '[project]',
        'name = "lugos-tools"',
        `version = "${version}"`,
        'readme = "README.md"',
        'authors = [{ name = "x" }]',
        'classifiers = ["Development Status :: 2 - Pre-Alpha"]',
        `dependencies = ["${requirement}"]`,
        '',
        '[project.urls]',
        'Homepage = "https://x"',
        'Repository = "https://x"',
        'Issues = "https://x"',
        '',
      ].join('\n')
    expect(
      pyprojectMetadataProblems('p', pyproject('0.2.0.dev0', 'lugos-core>=0.1.0,<0.2')),
    ).toEqual(['p: lugos-core>=0.1.0,<0.2 does not start at the version 0.2.0.dev0'])
    expect(pyprojectMetadataProblems('p', pyproject('0.2.0', 'lugos-core>=0.1.0,<0.2'))).toEqual([
      'p: lugos-core>=0.1.0,<0.2 does not start at the version 0.2.0',
    ])
    expect(
      pyprojectMetadataProblems('p', pyproject('0.2.0.dev0', 'lugos-core>=0.2.0.dev0,<0.3')),
    ).toEqual([])
    expect(pyprojectMetadataProblems('p', pyproject('0.2.0', 'lugos-core>=0.2.0,<0.3'))).toEqual([])
    for (const directory of members('python')) {
      const path = `python/${directory}/pyproject.toml`
      expect(pyprojectMetadataProblems(path, read(path))).toEqual([])
    }
  })

  it('compatibility.md does not claim that the registry carries the tree’s number', () => {
    const text = compatibilityMarkdown(PIN, '0.9.0', [])
    expect(text).not.toContain('a release on the registry carries the same number')
    expect(text).toContain('pre-release')
  })
})

describe('the Rust install', () => {
  it('every `cargo add --git` names lugos-core, so that every lugos crate comes from one source', () => {
    const paths = ['rust/README.md', ...members('rust').map((crate) => `rust/${crate}/README.md`)]
    const problems = paths.flatMap((path) =>
      [...read(path).matchAll(/`(cargo add [^`]*--git[^`]*)`/g)]
        .filter(([, command = '']) => !/\blugos-core\b/.test(command))
        .map(([, command]) => `${path}: ${command}`),
    )
    expect(problems).toEqual([])
  })
})

describe('the changelogs of the ports', () => {
  const counts = (language: string) => {
    const { rows } = parseParityMap(read(`conformance/parity/${language}.md`))
    const ported = rows.reduce((sum, row) => sum + row.ported, 0)
    const total = rows
      .filter((row) => row.file.endsWith('.test.ts'))
      .reduce((sum, row) => sum + row.total, 0)
    return `${ported} of ${total}`
  }
  const sections = (text: string) =>
    text
      .split(/^## /m)
      .slice(1)
      .map((section) => ({ heading: section.split('\n')[0] ?? '', body: section }))

  for (const [language, version] of [
    ['python', () => pythonVersion('core')],
    ['rust', rustVersion],
  ] as const) {
    it(`${language}/CHANGELOG.md opens on the tree's unreleased version with its pin and parity counts, then each release with its pin`, () => {
      const path = `${language}/CHANGELOG.md`
      expect(existsSync(join(ROOT, path))).toBe(true)
      const all = sections(existsSync(join(ROOT, path)) ? read(path) : '')
      // A tree still numbered as a release (pending above) opens on an Unreleased section.
      const head = released(language).includes(version()) ? 'Unreleased' : version()
      expect(all[0]?.heading).toContain(head)
      expect(all[0]?.body).toContain(`\`${PIN}\``)
      expect(all[0]?.body).toContain(counts(language))
      for (const release of RELEASES.filter((entry) => entry.language === language)) {
        const section = all.find((entry) => entry.heading.startsWith(release.version))
        expect(section?.body ?? `no section ${release.version}`).toContain(`\`${release.pin}\``)
      }
    })
  }
})

describe('the release steps', () => {
  it('the Rust release step runs cargo-semver-checks against the last release, which no lockfile holds', () => {
    const releasing = read('docs/releasing.md')
    const rust = releasing.slice(releasing.indexOf('## Rust (crates.io)'))
    expect(rust).toMatch(/^\s*.*cargo semver-checks[^\n]*--baseline-version/m)
    expect(read('rust/Cargo.lock')).not.toContain('cargo-semver-checks')
  })

  it('docs/releasing.md runs the preflight before each language publishes', () => {
    const releasing = read('docs/releasing.md')
    for (const language of ['typescript', 'python', 'rust']) {
      expect(releasing).toContain(`scripts/release-preflight.ts ${language}`)
    }
  })
})

describe('the release preflight', () => {
  const base = {
    language: 'python' as const,
    version: '0.2.0',
    released: ['0.1.0'],
    tags: ['v0.9.0', 'python-v0.1.0'],
    pendingChangesets: [],
    published: { 'lugos-core': ['0.1.0'], 'lugos-mcp': [] },
  }

  it('passes a version that no release, tag or registry holds', () => {
    expect(preflightProblems(base)).toEqual([])
  })

  it('refuses a version already released, tagged or on the registry', () => {
    expect(
      preflightProblems({
        ...base,
        version: '0.1.0',
        tags: ['python-v0.1.0'],
        published: { 'lugos-core': ['0.1.0'], 'lugos-mcp': [] },
      }),
    ).toEqual([
      'python 0.1.0 is already released (RELEASES in scripts/lib/corpus.ts)',
      'the tag python-v0.1.0 already exists',
      'lugos-core 0.1.0 is already on PyPI',
    ])
  })

  it('refuses a pre-release number, and a TypeScript release with pending changesets', () => {
    expect(preflightProblems({ ...base, version: '0.2.0.dev0' })).toEqual([
      'python 0.2.0.dev0 is a pre-release: set the release version first',
    ])
    expect(
      preflightProblems({
        ...base,
        language: 'typescript',
        version: '0.9.0',
        released: ['0.9.0'],
        tags: ['v0.9.0'],
        pendingChangesets: ['a.md', 'b.md'],
        published: { '@lugos/core': ['0.9.0'] },
      }),
    ).toEqual([
      'typescript 0.9.0 is already released (RELEASES in scripts/lib/corpus.ts)',
      'the tag v0.9.0 already exists',
      '2 changesets are pending (a.md, b.md): run changeset version first',
      '@lugos/core 0.9.0 is already on npm',
    ])
    expect(preflightProblems({ ...base, language: 'rust', version: '0.2.0-dev' })).toEqual([
      'rust 0.2.0-dev is a pre-release: set the release version first',
    ])
  })
})
