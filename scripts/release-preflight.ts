// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: git tag --list | bun scripts/release-preflight.ts <typescript|python|rust> [--offline]
// The release-mode preflight of docs/releasing.md (lugos-9tm.12): it refuses the language's
// version when it is a pre-release, a version `RELEASES` records, a git tag (read from standard
// input: the images have no git), or, for TypeScript, when changesets are pending; then it reads
// the registry (npm, PyPI or crates.io), read-only and without credentials, and refuses a version
// any package of the release already has there. Run it at release time only, in the pinned Bun
// image with the network: it is never part of `scripts/ci-local.sh`, and the tests run its checks
// on fixtures (scripts/test/release-truth.test.ts). `--offline` skips the registry. It publishes
// nothing.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RELEASES } from './lib/corpus.ts'
import { preflightProblems, type ReleaseLanguage } from './lib/release-preflight.ts'
import { readReleaseSet } from './lib/release-set.ts'

const language = process.argv[2] as ReleaseLanguage
if (!['typescript', 'python', 'rust'].includes(language)) {
  console.error('usage: bun scripts/release-preflight.ts <typescript|python|rust> [--offline]')
  process.exit(2)
}
const offline = process.argv.includes('--offline')
const read = (path: string) => readFileSync(path, 'utf8')

function treeVersion(): string {
  if (language === 'typescript') {
    return JSON.parse(read('typescript/packages/core/package.json')).version as string
  }
  if (language === 'python') {
    return /^version\s*=\s*"([^"]+)"/m.exec(read('python/core/pyproject.toml'))?.[1] ?? ''
  }
  return /\[workspace\.package\]\nversion\s*=\s*"([^"]+)"/.exec(read('rust/Cargo.toml'))?.[1] ?? ''
}

async function packages(): Promise<string[]> {
  if (language !== 'typescript') return [...(await readReleaseSet('.', language)).publish]
  return readdirSync('typescript/packages', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => JSON.parse(read(join('typescript/packages', entry.name, 'package.json'))).name)
}

/** The versions the registry lists for a package; none when it does not know the package. */
async function registryVersions(name: string): Promise<string[]> {
  const url =
    language === 'typescript'
      ? `https://registry.npmjs.org/${name.replace('/', '%2F')}`
      : language === 'python'
        ? `https://pypi.org/pypi/${name}/json`
        : `https://crates.io/api/v1/crates/${name}`
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'lugos-release-preflight' },
  })
  if (response.status === 404) return []
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  const body = (await response.json()) as {
    versions?: Record<string, unknown> | { num: string }[]
    releases?: Record<string, unknown>
  }
  if (language === 'python') return Object.keys(body.releases ?? {})
  if (language === 'rust') return ((body.versions ?? []) as { num: string }[]).map((v) => v.num)
  return Object.keys((body.versions ?? {}) as Record<string, unknown>)
}

const version = treeVersion()
const tags = process.stdin.isTTY
  ? []
  : read('/dev/stdin')
      .split('\n')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '')
const published: Record<string, string[]> = {}
if (!offline) for (const name of await packages()) published[name] = await registryVersions(name)
const problems = preflightProblems({
  language,
  version,
  released: RELEASES.filter((release) => release.language === language).map((r) => r.version),
  tags,
  pendingChangesets: readdirSync('.changeset').filter(
    (name) => name.endsWith('.md') && name !== 'README.md',
  ),
  published,
})
for (const problem of problems) console.error(`release-preflight: ${problem}`)
console.log(
  `release-preflight: ${language} ${version}: ${problems.length === 0 ? 'may be published' : `${problems.length} problem(s)`}${offline ? ' (registry not read)' : ''}`,
)
process.exit(problems.length === 0 ? 0 : 1)
