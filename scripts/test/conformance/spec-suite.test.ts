// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG1: the spec suite, `conformance/spec-suite.json`, regenerated from the tree at the pin.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  conversationStoreContract,
  modelPortContract,
  runStoreContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { extractEntries, plainTextCounts } from '../../conformance/extract.ts'
import { compareFiles, generateFiles } from '../../conformance/fixtures.ts'
import { buildSpecSuite, type SpecSuite } from '../../conformance/spec-suite.ts'
import { referenceFile } from '../../lib/layout.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(referenceFile(root, path), 'utf8')
const pinHashes: Record<string, string> = JSON.parse(
  read('scripts/test/fixtures/m15-pin-d93b935.json'),
).files
const WAVES = ['core', 'testing', 'provider-http', 'tools', 'hitl', 'rag', 'evals', 'otel']
const never = (): never => {
  throw new Error('not run')
}

describe('the spec suite', () => {
  it('FR-LANG1: given the tree at the pin, when bun scripts/conformance/generate.ts --check runs, then conformance/spec-suite.json equals what it regenerates, with every packages/*/test/**/*.test.ts file, its SHA-256 and its title entries in source order, contract entries named from the factories of @lugos/testing/contracts and no literal describe title, conformance/pin.json names d93b935, and the header counts equal the plain-text counts: 10 .each sites, template titles in 7 files (the specification said 8, a miscount, decisions 4 Dec "M15 T2"), 8 dynamic sites across waves 1 and 2', async () => {
    const files = await generateFiles(root)
    const problems = await compareFiles(root, files)
    expect(problems.filter((problem) => /spec-suite|pin\.json/.test(problem))).toEqual([])
    expect(JSON.parse(read('conformance/pin.json'))).toEqual({ commit: 'd93b935' })

    const suite: SpecSuite = JSON.parse(read('conformance/spec-suite.json'))
    expect(suite.pin).toBe('d93b935')
    const testFiles = Object.keys(pinHashes).filter((path) =>
      /^packages\/[^/]+\/test\/.*\.test\.ts$/.test(path),
    )
    expect(suite.files.map((file) => file.path)).toEqual(testFiles.sort())
    for (const file of suite.files) expect(file.sha256, file.path).toBe(pinHashes[file.path])

    // A usage test: a literal describe gives no entry, a plain title does, and the dynamic site
    // `it(name, run)` runs the run-store lifecycle contract, among others.
    const tenants = suite.files.find((file) =>
      file.path.endsWith('hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts'),
    )
    const titles = tenants?.entries.map((entry) =>
      entry.kind === 'dynamic' ? entry.source : entry.title,
    )
    expect(titles).not.toContain('keep runs and approvals per tenant')
    expect(titles).toContain('it(name, run)')
    for (const { name } of runStoreLifecycleContract(never)) expect(titles).toContain(name)

    const contractTitles = (path: string) =>
      suite.files
        .find((file) => file.path === path)
        ?.entries.filter((entry) => entry.kind === 'contract')
        .map((entry) => entry.title)
    expect(
      contractTitles('packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts'),
    ).toEqual(runStoreContract(never).map((c) => c.name))
    expect(
      contractTitles(
        'packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts',
      ),
    ).toEqual(conversationStoreContract(never).map((c) => c.name))
    expect(
      contractTitles('packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts'),
    ).toEqual(modelPortContract(never).map((c) => c.name))

    // The header against plain-text counts taken here, file by file.
    const plain: Record<string, { each: number; template: number; dynamic: number }> = {}
    for (const path of testFiles) {
      const name = path.split('/')[1] ?? ''
      const counts = plainTextCounts(read(path))
      const sum = plain[name] ?? { each: 0, template: 0, dynamic: 0 }
      plain[name] = sum
      sum.each += counts.each
      sum.template += counts.template
      sum.dynamic += counts.dynamic
    }
    const header = suite.counts
    for (const [name, counts] of Object.entries(plain)) {
      expect(header[name]?.each, name).toBe(counts.each)
      expect(header[name]?.template, name).toBe(counts.template)
      expect(header[name]?.dynamic, name).toBe(counts.dynamic)
      expect(header[name]?.plainText, name).toEqual(counts)
    }
    const inWaves = (key: 'each' | 'dynamic') =>
      WAVES.reduce((sum, name) => sum + (header[name]?.[key] ?? 0), 0)
    expect(inWaves('each')).toBe(10)
    expect(inWaves('dynamic')).toBe(8)
    const withTemplates = suite.files.filter((file) =>
      file.entries.some((entry) => entry.kind === 'template'),
    )
    // A grep over the files at the pin finds the same 7: abort-hooks, incomplete-replies and
    // long-run (core), trajectory (evals), contract, messages and responses (provider-http).
    expect(withTemplates.map((file) => file.path.split('/').at(-1))).toEqual([
      'abort-hooks.test.ts',
      'incomplete-replies.test.ts',
      'long-run.test.ts',
      'trajectory.test.ts',
      'contract.test.ts',
      'messages.test.ts',
      'responses.test.ts',
    ])
  })

  it('reads each kind of title entry from a test file, in source order', () => {
    const source = [
      "import { describe, expect, it } from 'vitest'",
      "describe('a literal describe', () => {",
      "  it('a plain title with \\'quotes\\'', () => {})",
      '  it(`a template without substitution`, () => {})',
      "  it.each([[1], [2], [3]])('case %s', (n) => expect(n).toBeGreaterThan(0))",
      "  it.each(table)('row %s', () => {})",
      `  it(\`given ${'$'}{name}, then it passes\`, run)`,
      '  for (const { name, run } of runStoreContract(make)) it(name, run)',
      `  describe(\`a template describe ${'$'}{x}\`, () => {})`,
      '})',
      "const notATest = { it: () => {} }; notATest.it('skipped')",
    ].join('\n')
    const { entries, contracts } = extractEntries(source)
    expect(entries).toEqual([
      { kind: 'plain', title: "a plain title with 'quotes'" },
      { kind: 'plain', title: 'a template without substitution' },
      { kind: 'each', title: 'case %s', cases: 3 },
      { kind: 'each', title: 'row %s', cases: null },
      { kind: 'template', title: `given ${'$'}{name}, then it passes` },
      { kind: 'dynamic', source: 'it(name, run)' },
      { kind: 'template', title: `a template describe ${'$'}{x}` },
    ])
    expect(contracts.get(5)).toEqual([{ contract: 'runStoreContract', keys: null }])
    expect(plainTextCounts(source)).toEqual({ each: 2, template: 2, dynamic: 1 })
  })

  it('finds the contract a dynamic site runs through a variable, and the keys of its object argument', () => {
    const source = [
      "import { it } from 'vitest'",
      'const cases = promptSourceContract((prompts) => wrap(prompts))',
      'for (const { name, run } of cases) it(name, run)',
      'for (const { name, run } of [...opaqueFieldContract({ runs: () => a, approvals })]) {',
      '  it(name, run)',
      '}',
    ].join('\n')
    const { contracts } = extractEntries(source)
    expect(contracts.get(0)).toEqual([{ contract: 'promptSourceContract', keys: null }])
    expect(contracts.get(1)).toEqual([
      { contract: 'opaqueFieldContract', keys: ['runs', 'approvals'] },
    ])
  })

  it('reads only test functions imported from vitest', () => {
    const source = "const test = executor()\ntest.waiting(name)\ntest('not a vitest test')"
    expect(extractEntries(source).entries).toEqual([])
    expect(plainTextCounts(source)).toEqual({ each: 0, template: 0, dynamic: 0 })
  })

  it('fails the generator naming the package when a header count differs from the plain-text count', async () => {
    await expect(
      buildSpecSuite(root, 'd93b935', {
        plainTextCounts: () => ({ each: 99, template: 0, dynamic: 0 }),
      }),
    ).rejects.toThrow(/packages\/\w[\w-]*: .*each/)
  })
})
