// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M17 (plan.md, ADR 0019): the repository layout. FR-LAY0: path identities resolve under their
// language roots. FR-LAY1: the gates read the TypeScript tree under its language root. FR-LAY2: a
// gate's entry point fails on an empty TypeScript tree. FR-LAY3: the evidence amendments keep
// every fixture byte for byte, and the pin files agree (M16 T1). FR-LAY4: after stage 1, the root holds no TypeScript tree
// and no snapshot, and the configuration files name no root-anchored path. FR-LAY5: the AGENTS.md
// files follow the tree. FR-LAY6: the relative links of the package, language and guide documents resolve.
// M16 (plan.md, ADR 0020): FR-FU16, the six references of lugos-602 name the current layout.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildSpecSuite } from '../conformance/spec-suite.ts'
import { sourceAliases } from '../lib/aliases.ts'
import { checkApi } from '../lib/api.ts'
import { checkCassettes } from '../lib/cassettes.ts'
import { runCriteriaCheck } from '../lib/criteria.ts'
import { scanWorkspace } from '../lib/deps.ts'
import { listPackages } from '../lib/dist.ts'
import {
  LANGUAGE_ROOTS,
  type Layout,
  layoutOf,
  REPOSITORY,
  referenceFile,
  referenceLayout,
  resolveReference,
  SNAPSHOT_DIRECTORIES,
} from '../lib/layout.ts'
import { packAll } from '../lib/pack.ts'
import { checkPinAgreement, readPin, readPinRecord, readWindow, recordPath } from '../lib/pin.ts'
import { findPublishInvocations } from '../lib/publish.ts'
import { writeBlocks } from '../lib/readme.ts'
import { measureWorkspace } from '../lib/size.ts'
import { checkLicenceCopies } from '../lib/spdx.ts'
import { checkUsage } from '../lib/usage.ts'
import { linksUsageTests } from '../lib/usage-docs.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')
const sha256 = (path: string) =>
  createHash('sha256')
    .update(readFileSync(join(REPOSITORY, path)))
    .digest('hex')

let scratch = ''
afterEach(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true })
  scratch = ''
})

/** A scratch repository whose TypeScript tree is under `typescript/`, shared folders at its root. */
function plantedRepository(): Layout {
  scratch = mkdtempSync(join(tmpdir(), 'lugos-layout-'))
  const put = (path: string, content: string) => {
    mkdirSync(join(scratch, path, '..'), { recursive: true })
    writeFileSync(join(scratch, path), content)
  }
  put('LICENSE', 'Licence.\n')
  put('LICENSE.fr', 'Licence.\n')
  put(
    'docs/context/plan.md',
    [
      '## M1 — specification',
      '',
      '**Status:** in exit',
      '',
      '### Criteria',
      '',
      '| ID | Then |',
      '|---|---|',
      '| FR-Z1 | a package test |',
      '| FR-Z2 | an example test |',
      '| FR-Z3 | a script test |',
      '',
    ].join('\n'),
  )
  put('docs/guides/alpha.md', '# Alpha\n\n```ts\nexport const guide = 1\n```\n')
  put(
    'scripts/test/s.test.ts',
    "it('FR-Z3: given a script, when it runs, then it passes', () => {})\n",
  )
  const ts = 'typescript'
  put(
    `${ts}/packages/alpha/package.json`,
    JSON.stringify({
      name: '@lugos/alpha',
      version: '1.0.0',
      exports: { '.': './dist/index.js' },
      files: ['dist'],
      scripts: { release: 'npm publish' },
    }),
  )
  put(`${ts}/packages/alpha/src/index.ts`, 'export const a = 1\n')
  put(`${ts}/packages/alpha/dist/index.js`, 'export const a = 1\n')
  put(`${ts}/packages/alpha/dist/index.d.ts`, 'export declare const a = 1;\n')
  put(`${ts}/packages/alpha/README.md`, '# Alpha\n\n```ts\nexport const readme = 1\n```\n')
  put(
    `${ts}/packages/alpha/test/a.test.ts`,
    "it('FR-Z1: given a package, when it runs, then it passes', () => {})\n",
  )
  put(`${ts}/packages/alpha/test/cassettes/leak.json`, '{"key": "sk-live0123456789abcdefXYZ"}\n')
  put(
    `${ts}/packages/alpha/test/usage/use-a.test.ts`,
    "import { a } from '@lugos/alpha'\nit('uses a', () => a)\n",
  )
  put(
    `${ts}/examples/e/e.test.ts`,
    "it('FR-Z2: given an example, when it runs, then it passes', () => {})\n",
  )
  return { repository: scratch, typescript: join(scratch, ts) }
}

describe('M17 layout', () => {
  it('FR-LAY0: given scripts/lib/layout.ts and the identities of the tree, when resolveReference maps each identity, then TypeScript identities join the TypeScript language root, Python and Rust snapshots their folders, any other path is unchanged, and every identity of the data files resolves to a file', () => {
    const roots = ['typescript', { python: 'python/api', rust: 'rust/api' }] as const
    expect(resolveReference('packages/core/test/a.test.ts', ...roots)).toBe(
      'typescript/packages/core/test/a.test.ts',
    )
    expect(resolveReference('examples/guides.test.ts', ...roots)).toBe(
      'typescript/examples/guides.test.ts',
    )
    expect(resolveReference('api/core.d.ts', ...roots)).toBe('typescript/api/core.d.ts')
    expect(resolveReference('api/python/core.pyi', ...roots)).toBe('python/api/core.pyi')
    expect(resolveReference('api/rust/core.txt', ...roots)).toBe('rust/api/core.txt')
    for (const unchanged of ['scripts/test/a.test.ts', 'python/core/src', 'docs/x.md', 'api/x']) {
      expect(resolveReference(unchanged, ...roots)).toBe(unchanged)
    }
    expect(resolveReference('packages/core', '.')).toBe('packages/core')

    const identities = new Set<string>()
    const suite = JSON.parse(read('conformance/spec-suite.json'))
    for (const file of suite.files) identities.add(file.path)
    for (const map of ['conformance/parity/python.md', 'conformance/parity/rust.md']) {
      for (const match of read(map).matchAll(/^\| `([^`]+)` \|/gm)) identities.add(match[1] ?? '')
    }
    for (const entry of JSON.parse(read('conformance/guarded.json')).entries) {
      identities.add(entry.file)
    }
    for (const fixture of new Set([
      'm12-suite-5769429',
      'm13-suite-5fedb32',
      'm14-suite-badfabc',
      'm15-pin-d93b935',
      recordPath(readPin(REPOSITORY)).slice('scripts/test/fixtures/'.length, -'.json'.length),
    ])) {
      const data = JSON.parse(read(`scripts/test/fixtures/${fixture}.json`))
      for (const key of [...Object.keys(data.files), ...Object.keys(data.core ?? {})]) {
        identities.add(key)
      }
    }
    for (const name of ['core', 'tools', 'testing', 'provider-http', 'hitl', 'rag', 'evals']) {
      for (const fault of JSON.parse(read(`scripts/faults/${name}.json`)))
        identities.add(fault.file)
    }
    for (const record of ['m11', 'm12', 'm13', 'm14']) {
      for (const match of read(`docs/context/usage/${record}-red-evidence.md`).matchAll(
        /`((?:packages|examples|api)\/[^`]+)`/g,
      )) {
        identities.add(match[1] ?? '')
      }
    }
    identities.delete('')
    expect(identities.size).toBeGreaterThan(500)
    const missing = [...identities].filter(
      (id) => !existsSync(join(REPOSITORY, resolveReference(id))),
    )
    expect(missing).toEqual([])
  })

  it('FR-LAY1: given a scratch repository whose TypeScript tree is under typescript/ and whose shared folders are at its root, when the gates run on its layout, then each finds the planted package, snapshot, example or test there and reports it by its identity', async () => {
    const layout = plantedRepository()
    const { repository, typescript } = layout
    expect(layoutOf(layout)).toBe(layout)
    expect(referenceFile(layout, 'packages/alpha/README.md')).toBe(
      join(typescript, 'packages/alpha/README.md'),
    )
    expect(referenceFile(layout, 'docs/guides/alpha.md')).toBe(
      join(repository, 'docs/guides/alpha.md'),
    )

    expect(await listPackages(layout)).toEqual(['alpha'])
    expect(sourceAliases(layout).map((alias) => alias.replacement)).toEqual([
      join(typescript, 'packages/alpha/src/index.ts'),
    ])
    expect(await checkApi(layout, { update: true })).toEqual([])
    expect(existsSync(join(typescript, 'api/alpha.d.ts'))).toBe(true)
    expect(existsSync(join(repository, 'api'))).toBe(false)
    expect(checkUsage(layout).coverage.find((row) => row.package === '@lugos/alpha')?.used).toEqual(
      ['a'],
    )
    const workspace = await scanWorkspace(layout)
    expect(workspace.packages.map((pkg) => pkg.name)).toEqual(['@lugos/alpha'])
    expect(workspace.examples.map((file) => file.path)).toEqual(['examples/e/e.test.ts'])
    expect(
      (await measureWorkspace(layout, { alpha: 10 })).map(({ directory, lines }) => ({
        directory,
        lines,
      })),
    ).toEqual([{ directory: 'alpha', lines: 1 }])
    expect(await checkCassettes(layout)).toEqual([
      { path: 'packages/alpha/test/cassettes/leak.json', lines: [1] },
    ])
    const criteria = await runCriteriaCheck(layout)
    expect(criteria.out).toContain('criteria: M1 (in exit): 3/3 covered')
    expect(criteria.exitCode).toBe(0)
    const blocks = await writeBlocks(layout, join(repository, '.blocks'))
    expect(blocks.map((block) => block.readme)).toEqual([
      'packages/alpha/README.md',
      'docs/guides/alpha.md',
    ])
    expect(await checkLicenceCopies(layout)).toContainEqual({
      path: 'packages/alpha/LICENSE',
      reason: 'is missing: copy LICENSE from the root',
    })
    expect((await findPublishInvocations(layout)).map((found) => found.file)).toEqual([
      'packages/alpha/package.json',
    ])
    expect((await buildSpecSuite(layout, 'abc')).files.map((file) => file.path)).toEqual([
      'packages/alpha/test/a.test.ts',
      'packages/alpha/test/usage/use-a.test.ts',
    ])
    const packed: string[] = []
    const { faults } = packAll({
      root: layout,
      out: join(repository, '.pack'),
      packer: (directory) => {
        packed.push(directory)
        throw new Error('not packed')
      },
    })
    expect(packed).toEqual([join(typescript, 'packages/alpha')])
    expect(faults).toEqual([{ package: '@lugos/alpha', fault: 'not packed' }])
  })

  it('FR-LAY2: given a repository with an empty TypeScript tree, when a gate entry point takes its layout, then it fails naming the language root it found empty, and every entry point of a listing gate takes its layout that way', () => {
    scratch = mkdtempSync(join(tmpdir(), 'lugos-layout-'))
    mkdirSync(join(scratch, LANGUAGE_ROOTS.typescript, 'packages'), { recursive: true })
    expect(() => referenceLayout(scratch)).toThrow(
      `layout: the TypeScript tree at ${join(scratch, LANGUAGE_ROOTS.typescript)} has 0 package(s) and 0 API snapshot(s); each must be at least one`,
    )
    expect(referenceLayout().typescript).toBe(join(REPOSITORY, LANGUAGE_ROOTS.typescript))
    const entryPoints = [
      'scripts/build.ts',
      'scripts/check-api.ts',
      'scripts/check-cassettes.ts',
      'scripts/check-criteria.ts',
      'scripts/check-deps.ts',
      'scripts/check-publish.ts',
      'scripts/check-readme.ts',
      'scripts/check-spdx.ts',
      'scripts/check-standards.ts',
      'scripts/check-usage.ts',
      'scripts/conformance/generate.ts',
      'scripts/faults.ts',
      'scripts/minimality.ts',
      'scripts/pack.ts',
      'scripts/report-size.ts',
    ]
    expect(entryPoints.filter((path) => !read(path).includes('referenceLayout('))).toEqual([])
  })

  it('FR-LAY3: given the files ADR 0019 §6 lists and the hash fixtures, when the evidence tests run, then each amended file is listed in the AMENDED table of every earlier criterion whose suite holds it and, while the pin record holds its version at d93b935, in the pin window FR-LANG0 reads, citing the decisions row of 7 Dec; the four fixtures are byte-identical to b74d031f, and conformance/pin.json, PIN, the spec-suite and fixture headers and the pin record name one commit (amended in M16 T1, decisions, 7 Dec, "M16 evidence amendments")', () => {
    expect(
      Object.fromEntries(
        [
          'scripts/test/fixtures/m12-suite-5769429.json',
          'scripts/test/fixtures/m13-suite-5fedb32.json',
          'scripts/test/fixtures/m14-suite-badfabc.json',
          'scripts/test/fixtures/m15-pin-d93b935.json',
        ].map((path) => [path, sha256(path)]),
      ),
    ).toEqual({
      'scripts/test/fixtures/m12-suite-5769429.json':
        'aefe94f7c9acf3e6165ddf34efb31a92ecc24da5da7dc7347b439b6feb4cc4ce',
      'scripts/test/fixtures/m13-suite-5fedb32.json':
        '7a88d45d8fb287cd1c8f22c23b74a73adc2008db94ee790f5363d2cf4bcda544',
      'scripts/test/fixtures/m14-suite-badfabc.json':
        '1a236d6f2f5d863d0c1d339e9b2efdcfb6490409fa5644b8995e12671ca22c4a',
      'scripts/test/fixtures/m15-pin-d93b935.json':
        '7c2393916081730b9e9e6a4467169d8bc9528d56e257e6bb46846fc26ee83813',
    })
    // conformance/pin.json is no longer a literal: it agrees with PIN, the headers and its record.
    expect(checkPinAgreement(REPOSITORY)).toEqual([])
    const amended = [
      'examples/guides.test.ts',
      'examples/readme-blocks.test.ts',
      'scripts/test/m11-evidence.test.ts',
      'scripts/test/m12-evidence.test.ts',
      'scripts/test/m13-evidence.test.ts',
      'scripts/test/m14-evidence.test.ts',
      'scripts/test/pack.test.ts',
      'scripts/test/pack/smoke.test.ts',
      'scripts/test/reachability.test.ts',
      'scripts/test/release-config.test.ts',
      'scripts/test/release-version.test.ts',
      'scripts/test/sbom.test.ts',
      'scripts/test/usage-docs.test.ts',
    ]
    const suites = [
      ['m12', 'm12-suite-5769429'],
      ['m13', 'm13-suite-5fedb32'],
      ['m14', 'm14-suite-badfabc'],
    ] as const
    const problems: string[] = []
    for (const [evidence, fixture] of suites) {
      const keys = Object.keys(JSON.parse(read(`scripts/test/fixtures/${fixture}.json`)).files)
      const source = read(`scripts/test/${evidence}-evidence.test.ts`)
      const table = /const AMENDED[^=]*= \{\n([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
      expect(source).toContain('"M17 evidence amendments"')
      for (const path of amended.filter((file) => keys.includes(file))) {
        const entry = new RegExp(
          `'${path.replaceAll('/', '\\/')}':\\s*(?:M17|\`[^\`]*\\$\\{M17\\}\`)`,
        )
        if (!entry.test(table)) problems.push(`${evidence}: ${path} is not amended for M17`)
      }
    }
    // FR-LANG0: the M17 rows are in the window while the pinned version of each file is the one
    // of the M15 pin record; after a pin move the pinned tree holds the M17 edits, and they leave it.
    const atM15 = JSON.parse(read('scripts/test/fixtures/m15-pin-d93b935.json')).files
    const pinned = readPinRecord(REPOSITORY, readPin(REPOSITORY)).files
    const window = readWindow(REPOSITORY)
    const held = amended.filter((path) => path in atM15 && pinned[path] === atM15[path])
    expect([0, amended.length]).toContain(held.length)
    for (const path of held) {
      const cited = window[path]?.some(
        (change) => change.date === '7 Dec' && change.decision === 'M17 evidence amendments',
      )
      if (!cited) problems.push(`m15: ${path} is not in the pin window for M17`)
    }
    expect(problems).toEqual([])
  })

  it('FR-LAY4: given the tree after stage 1, when the layout evidence test reads it, then no packages/, examples/, api/*.d.ts, api/python/ or api/rust/ is at the root, typescript/, python/api/ and rust/api/ hold them, and the configuration files name no root-anchored packages/ or examples/ path', () => {
    const atRoot = ['packages', 'examples', 'api', 'tsconfig.base.json', 'tsconfig.build.json']
    expect(atRoot.filter((path) => existsSync(join(REPOSITORY, path)))).toEqual([])
    const holds = (directory: string, suffix: string) =>
      readdirSync(join(REPOSITORY, directory)).filter((name) => name.endsWith(suffix)).length
    expect(holds('typescript/packages', '')).toBeGreaterThan(0)
    expect(holds('typescript/examples', '')).toBeGreaterThan(0)
    expect(holds('typescript/api', '.d.ts')).toBeGreaterThan(0)
    expect(holds('python/api', '.pyi')).toBeGreaterThan(0)
    expect(holds('rust/api', '.txt')).toBeGreaterThan(0)
    expect(LANGUAGE_ROOTS.typescript).toBe('typescript')
    expect(SNAPSHOT_DIRECTORIES).toEqual({ python: 'python/api', rust: 'rust/api' })

    const configurations = [
      'package.json',
      'tsconfig.json',
      'scripts/tsconfig.json',
      'biome.json',
      'vitest.config.ts',
      'test-setup.ts',
      '.gitignore',
      'bunfig.toml',
      'bunfig.live.toml',
      'scripts/ci-local.sh',
    ]
    const rootAnchored = /(?<![\w./-])(?:\.\/)?(?:packages|examples)\//
    const found = configurations.flatMap((path) =>
      read(path)
        .split('\n')
        .flatMap((line, index) =>
          rootAnchored.test(line) ? [`${path}:${index + 1}: ${line}`] : [],
        ),
    )
    expect(found).toEqual([])
    expect(rootAnchored.test("include: ['packages/*/test/**']")).toBe(true)
    expect(rootAnchored.test('LIVE_DIR=./examples/golden-live')).toBe(true)
    expect(rootAnchored.test("include: ['typescript/packages/*/test/**']")).toBe(false)
  })

  it('FR-LAY5: given the root AGENTS.md, every folder AGENTS.md and the root README, when the layout evidence test reads them, then the root table lists typescript/AGENTS.md, which holds the rules of the former packages/ and examples/ files, and no moved path, every relative link of an AGENTS.md or of the README resolves, and the README describes the per-language tree', () => {
    const table = [...read('AGENTS.md').matchAll(/^\| \[([\w./-]+\/)\]\(\1AGENTS\.md\) \|/gm)].map(
      (match) => match[1],
    )
    expect(table).toContain('typescript/')
    expect(table.filter((folder) => /^(?:packages|examples|api)\//.test(folder ?? ''))).toEqual([])
    const rules = read('typescript/AGENTS.md')
    expect(rules).toContain('## Tests')
    expect(rules).toContain('## Examples')
    expect(rules).toContain('### Usage tests document the SDK')

    const folders = ['', ...table.map((folder) => folder ?? '')]
    const broken = folders.flatMap((folder) =>
      [...read(`${folder}AGENTS.md`).matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)]
        .map((match) => match[1] ?? '')
        .filter((link) => !existsSync(join(REPOSITORY, folder, link)))
        .map((link) => `${folder}AGENTS.md: ${link}`),
    )
    expect(folders.length).toBeGreaterThan(5)
    expect(broken).toEqual([])

    const glossary = read('docs/context/glossary.md')
    expect(glossary).toMatch(/^\| \*\*Language root\*\* \| .*`typescript\/`.*\|.*identit/m)

    const readme = read('README.md')
    const layout =
      readme.split('\n').find((line) => line.startsWith('**Repository layout.**')) ?? ''
    for (const folder of ['typescript/packages/', 'typescript/api/', 'typescript/examples/']) {
      expect(layout).toContain(`\`${folder}\``)
    }
    for (const folder of ['python/', 'rust/', 'conformance/', 'scripts/']) {
      expect(layout).toContain(`[\`${folder}\`]`)
    }
    const links = [...readme.matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)].map(
      (match) => match[1] ?? '',
    )
    expect(links.length).toBeGreaterThan(20)
    expect(links.filter((link) => !existsSync(join(REPOSITORY, link)))).toEqual([])
  })

  it('FR-LAY6: given every package README of typescript/, python/ and rust/, the language READMEs and docs/guides/, when the layout evidence test reads them, then every relative link resolves from the file that holds it', () => {
    const SKIPPED = new Set(['node_modules', 'dist', '.venv', '.venv-3.14', 'target', '.pack'])
    const markdown = (directory: string): string[] =>
      readdirSync(join(REPOSITORY, directory), { withFileTypes: true }).flatMap((entry) => {
        const path = `${directory}/${entry.name}`
        if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : markdown(path)
        return entry.name.endsWith('.md') && !entry.name.startsWith('CHANGELOG') ? [path] : []
      })
    const files = [
      ...['typescript/packages', 'python', 'rust'].flatMap((root) =>
        markdown(root).filter((path) => path.endsWith('/README.md')),
      ),
      ...markdown('docs/guides'),
    ]
    expect(files.filter((path) => path.startsWith('typescript/packages/')).length).toBe(16)
    expect(files).toContain('python/README.md')
    expect(files).toContain('rust/README.md')
    expect(files.filter((path) => path.startsWith('docs/guides/')).length).toBeGreaterThan(10)
    const broken = files.flatMap((path) => {
      const folder = join(REPOSITORY, path, '..')
      return [...read(path).matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#[^)]*)?\)/g)]
        .map((match) => match[1] ?? '')
        .filter((link) => !existsSync(join(folder, link)))
        .map((link) => `${path}: ${link}`)
    })
    expect(broken).toEqual([])

    // A README links its usage tests by the URL of the current layout; the URL of the layout
    // before M17 no longer resolves on main, so FR-USE8's check refuses it.
    const usage = (root: string) =>
      `[usage](https://github.com/belenos-org/lugos/tree/main/${root}packages/tools/test/usage)`
    expect(linksUsageTests(usage('typescript/'), 'tools')).toBe(true)
    expect(linksUsageTests(usage(''), 'tools')).toBe(false)
  })
})

describe('M16 frozen references', () => {
  it('FR-FU16: given the six frozen references of lugos-602 and every reference source under typescript/, when the layout test resolves them, then the four usage-test URLs name tree/main/typescript/packages/ and resolve to a file and its heading, the two comments name typescript/AGENTS.md and its Tests section, and no reference source cites a URL or an AGENTS.md path that does not resolve', () => {
    const PREFIX = 'https://github.com/belenos-org/lugos/'
    const URLS: Record<string, string> = {
      'typescript/packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts':
        'typescript/packages/a2ui/README.md#supported-scope',
      'typescript/packages/a2ui/test/usage/send-only-valid-surfaces-to-the-client.test.ts':
        'typescript/packages/a2ui/README.md#minimal-example',
      'typescript/packages/elysia/test/usage/recover-a-durable-run.test.ts':
        'typescript/packages/elysia/README.md#durable-runs',
      'typescript/packages/elysia/test/usage/wrap-the-approval-desk.test.ts':
        'typescript/packages/elysia/README.md#routes-and-status-codes',
    }
    const COMMENTS = [
      'typescript/packages/a2a/test/support/runs.ts',
      'typescript/packages/mcp/test/conformance/runs.ts',
    ]
    for (const [path, target] of Object.entries(URLS)) {
      expect(read(path), path).toContain(`// ${PREFIX}tree/main/${target}\n`)
    }
    for (const path of COMMENTS) {
      expect(read(path).replaceAll(/\n\/\/ /g, ' '), path).toContain(
        '(typescript/AGENTS.md, Tests)',
      )
    }

    // GitHub's anchor of a Markdown heading: lower case, punctuation dropped, spaces as hyphens.
    const anchors = (path: string) =>
      [...read(path).matchAll(/^#{1,6} (.+)$/gm)].map((match) =>
        (match[1] ?? '')
          .trim()
          .toLowerCase()
          .replaceAll(/[^\w\- ]/g, '')
          .replaceAll(' ', '-'),
      )
    const SKIPPED = new Set(['node_modules', 'dist', '.pack'])
    const sources = (directory: string): string[] =>
      readdirSync(join(REPOSITORY, directory), { withFileTypes: true }).flatMap((entry) => {
        const path = `${directory}/${entry.name}`
        if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sources(path)
        return entry.name.endsWith('.ts') ? [path] : []
      })
    const files = sources('typescript')
    expect(files).toEqual(expect.arrayContaining([...Object.keys(URLS), ...COMMENTS]))
    const broken: string[] = []
    for (const path of files) {
      const text = read(path)
      for (const match of text.matchAll(
        /https:\/\/github\.com\/belenos-org\/lugos\/(?:tree|blob)\/main\/([\w./-]+)(?:#([\w-]+))?/g,
      )) {
        const [url, target = '', anchor] = match
        if (target.includes('${') || text.slice(match.index + url.length).startsWith('${')) continue
        if (!existsSync(join(REPOSITORY, target))) broken.push(`${path}: ${url}`)
        else if (anchor !== undefined && !anchors(target).includes(anchor)) {
          broken.push(`${path}: ${url}`)
        }
      }
      for (const [cited] of text.matchAll(/(?<![\w./-])[\w./-]*AGENTS\.md/g)) {
        if (!existsSync(join(REPOSITORY, cited))) broken.push(`${path}: ${cited}`)
      }
    }
    expect(broken).toEqual([])
    expect(anchors('typescript/AGENTS.md')).toContain('tests')
  })
})
