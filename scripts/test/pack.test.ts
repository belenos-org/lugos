// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PK1 to FR-PK3: the archives pack.ts builds, and the faults it refuses (ADR 0013, section 5).
// The tests pack the built workspace (test-bun builds first) into a temporary directory, as
// pack.ts does into .pack/; the planted faults use a two-package fixture workspace.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveReference } from '../lib/layout.ts'
import { type Archive, bunPack, packAll, publishOrder, readArchive } from '../lib/pack.ts'
import { writeSboms } from '../lib/sbom.ts'

const scratch = mkdtempSync(join(tmpdir(), 'lugos-pack-test-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const rootLicence = readFileSync('LICENSE')
const rootLicenceFr = readFileSync('LICENSE.fr')
const NAMES = [
  'a2a',
  'a2ui',
  'ag-ui',
  'context',
  'core',
  'elysia',
  'evals',
  'governance',
  'hitl',
  'mcp',
  'models',
  'otel',
  'provider-http',
  'rag',
  'stores',
  'testing',
  'tools',
].map((name) => `@lugos/${name}`)

type Manifest = Record<string, unknown> & {
  version: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

describe('the archives of the workspace', () => {
  let archives: Archive[] = []
  let faults: unknown[] = []
  const out = join(scratch, 'workspace')

  beforeAll(() => {
    writeSboms('.')
    const result = packAll({ root: '.', out })
    archives = result.archives
    faults = result.faults
  })

  it('FR-PK1: given the archives, when each is listed, then each holds its manifest, README, licence texts identical to the root, SBOM and built entry with declarations, and no test, build-info or source file', () => {
    expect(faults).toEqual([])
    expect(archives.map((archive) => archive.name).sort()).toEqual(NAMES)
    for (const archive of archives) {
      const files = readArchive(readFileSync(join(out, archive.file)))
      const paths = [...files.keys()]
      for (const required of [
        'package.json',
        'README.md',
        'LICENSE',
        'LICENSE.fr',
        'sbom.cdx.json',
        'dist/index.js',
        'dist/index.d.ts',
      ]) {
        expect(paths, `${archive.name} ${required}`).toContain(required)
      }
      expect(files.get('LICENSE')?.equals(rootLicence), archive.name).toBe(true)
      expect(files.get('LICENSE.fr')?.equals(rootLicenceFr), archive.name).toBe(true)
      const stray = paths.filter(
        (path) =>
          path.startsWith('src/') ||
          path.endsWith('.tsbuildinfo') ||
          /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path),
      )
      expect(stray, archive.name).toEqual([])
      const sbom = JSON.parse(files.get('sbom.cdx.json')?.toString('utf8') ?? '{}')
      expect(sbom.metadata?.component?.name).toBe(archive.name)
    }
  })

  it('FR-PK2: given the archives, when each package.json is read, then none is private or holds a workspace: range, @lugos dependencies are pinned to the group version, and access, licence and keywords are set', () => {
    const version: string = JSON.parse(
      readFileSync(resolveReference('packages/core/package.json'), 'utf8'),
    ).version
    expect(archives).toHaveLength(17)
    for (const archive of archives) {
      const manifest: Manifest = JSON.parse(
        readArchive(readFileSync(join(out, archive.file)))
          .get('package.json')
          ?.toString('utf8') ?? '{}',
      )
      expect(manifest.version, archive.name).toBe(version)
      expect('private' in manifest, archive.name).toBe(false)
      expect(JSON.stringify(manifest), archive.name).not.toContain('workspace:')
      for (const [name, range] of Object.entries({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
      })) {
        if (name.startsWith('@lugos/')) expect(range, `${archive.name} ${name}`).toBe(version)
      }
      expect(manifest.publishConfig, archive.name).toEqual({ access: 'public' })
      expect(manifest.license, archive.name).toBe('CECILL-C')
      expect(manifest.keywords, archive.name).toContain('lugos')
    }
  })

  it('orders the archives for publication with every dependency before its dependents, core first', () => {
    const order = publishOrder(archives, '.').map((archive) => archive.name)
    expect(order[0]).toBe('@lugos/core')
    expect(order.sort()).toEqual([...NAMES].sort())
    const position = new Map(
      publishOrder(archives, '.').map((archive, index) => [archive.name, index]),
    )
    for (const archive of archives) {
      const manifest: Manifest = JSON.parse(
        readFileSync(
          resolveReference(`packages/${archive.name.slice('@lugos/'.length)}/package.json`),
          'utf8',
        ),
      )
      for (const name of Object.keys(manifest.dependencies ?? {})) {
        if (name.startsWith('@lugos/')) {
          expect(position.get(name) ?? -1, `${name} before ${archive.name}`).toBeLessThan(
            position.get(archive.name) ?? -1,
          )
        }
      }
    }
  })
})

/** A minimal ustar archive under `package/`, gzipped, as a packer that copies files verbatim. */
function tarball(files: ReadonlyMap<string, Buffer>): Buffer {
  const blocks: Buffer[] = []
  for (const [path, content] of files) {
    const header = Buffer.alloc(512)
    const field = (offset: number, length: number, value: string) =>
      header.write(value.padEnd(length, '\0').slice(0, length), offset, 'latin1')
    field(0, 100, `package/${path}`)
    field(100, 8, '0000644\0')
    field(108, 8, '0000000\0')
    field(116, 8, '0000000\0')
    field(124, 12, `${content.length.toString(8).padStart(11, '0')}\0`)
    field(136, 12, '00000000000\0')
    field(148, 8, '        ')
    field(156, 1, '0')
    field(257, 6, 'ustar\0')
    field(263, 2, '00')
    let sum = 0
    for (const byte of header) sum += byte
    field(148, 8, `${sum.toString(8).padStart(6, '0')}\0 `)
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

/** Every file under `directory` that a package's `files` (`dist`, `README.md`, ...) names. */
function verbatimPacker(directory: string, destination: string): string {
  const files = new Map<string, Buffer>()
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  files.set('package.json', readFileSync(join(directory, 'package.json')))
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) visit(path)
      else if (
        manifest.files.some((name: string) => path === name || path.startsWith(`${name}/`))
      ) {
        files.set(path, readFileSync(join(directory, path)))
      }
    }
  }
  visit('')
  mkdirSync(destination, { recursive: true })
  const file = join(destination, `${manifest.name.replace('@', '').replace('/', '-')}.tgz`)
  writeFileSync(file, tarball(files))
  return file
}

/** Two packages, `@lugos/a` and `@lugos/b` (which needs a), complete and ready to pack. */
function fixtureWorkspace(name: string): string {
  const root = join(scratch, name)
  const write = (path: string, content: string | Buffer) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  write(
    'package.json',
    JSON.stringify({ name: 'fixture', private: true, workspaces: ['packages/*'] }),
  )
  write('LICENSE', rootLicence)
  write('LICENSE.fr', rootLicenceFr)
  for (const [directory, dependencies] of [
    ['a', {}],
    ['b', { '@lugos/a': 'workspace:*' }],
  ] as const) {
    write(
      `packages/${directory}/package.json`,
      JSON.stringify({
        name: `@lugos/${directory}`,
        version: '1.0.0',
        type: 'module',
        license: 'CECILL-C',
        keywords: ['lugos'],
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
        files: [
          'dist',
          '!dist/.tsbuildinfo',
          'README.md',
          'LICENSE',
          'LICENSE.fr',
          'sbom.cdx.json',
        ],
        publishConfig: { access: 'public' },
        dependencies,
      }),
    )
    for (const file of ['README.md', 'sbom.cdx.json', 'dist/index.js', 'dist/index.d.ts']) {
      write(`packages/${directory}/${file}`, `${file}\n`)
    }
    write(`packages/${directory}/LICENSE`, rootLicence)
    write(`packages/${directory}/LICENSE.fr`, rootLicenceFr)
  }
  return root
}

describe('pack.ts faults', () => {
  it('FR-PK3: given a source file listed in files, a licence that differs from the root, "private" set, or no keywords, when pack runs, then it fails naming the package and the fault', () => {
    const plant = (
      name: string,
      change: (root: string, manifest: Record<string, unknown>) => void,
    ) => {
      const root = fixtureWorkspace(name)
      const manifestPath = join(root, 'packages/a/package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      change(root, manifest)
      writeFileSync(manifestPath, JSON.stringify(manifest))
      // The test packer copies the files as they are, as a packer that kept them would.
      return packAll({ root, out: join(root, '.pack'), packer: verbatimPacker }).faults.filter(
        (fault) => fault.package === '@lugos/a',
      )
    }
    expect(
      plant('source-file', (root, manifest) => {
        mkdirSync(join(root, 'packages/a/src'))
        writeFileSync(join(root, 'packages/a/src/index.ts'), '\n')
        manifest.files = [...(manifest.files as string[]), 'src']
      }),
    ).toEqual([{ package: '@lugos/a', fault: 'src/index.ts is a source file' }])
    expect(
      plant('changed-licence', (root) => {
        writeFileSync(join(root, 'packages/a/LICENSE'), 'Another licence.\n')
      }),
    ).toEqual([{ package: '@lugos/a', fault: "LICENSE differs from the repository root's" }])
    expect(
      plant('private', (_root, manifest) => {
        manifest.private = true
      }),
    ).toEqual([{ package: '@lugos/a', fault: 'package.json: "private" is set' }])
    expect(
      plant('no-keywords', (_root, manifest) => {
        delete manifest.keywords
      }),
    ).toEqual([
      { package: '@lugos/a', fault: 'package.json: keywords must be a list holding "lugos"' },
    ])
  })

  it('passes a complete fixture workspace', () => {
    const root = fixtureWorkspace('complete')
    const result = packAll({ root, out: join(root, '.pack'), packer: bunPack })
    expect(result.faults).toEqual([])
    expect(result.archives.map((archive) => archive.name)).toEqual(['@lugos/a', '@lugos/b'])
  })

  it('FR-PK3: given LICENSE.fr removed from a package files, a workspace: range left in a packed manifest, or a test file in dist, when pack runs, then it fails naming the package and the fault', () => {
    const noLicence = fixtureWorkspace('no-licence')
    const manifestPath = join(noLicence, 'packages/b/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.files = manifest.files.filter((name: string) => name !== 'LICENSE.fr')
    writeFileSync(manifestPath, JSON.stringify(manifest))
    expect(packAll({ root: noLicence, out: join(noLicence, '.pack') }).faults).toEqual([
      // bun pm pack, like npm, adds LICENSE* files whatever `files` says: the fault is the list.
      { package: '@lugos/b', fault: 'package.json: files does not list LICENSE.fr' },
    ])

    const verbatim = fixtureWorkspace('workspace-range')
    expect(
      packAll({ root: verbatim, out: join(verbatim, '.pack'), packer: verbatimPacker }).faults,
    ).toEqual([
      {
        package: '@lugos/b',
        fault: 'package.json: dependencies.@lugos/a is "workspace:*", expected "1.0.0"',
      },
    ])

    const testFile = fixtureWorkspace('test-file')
    writeFileSync(join(testFile, 'packages/a/dist/index.test.js'), '\n')
    expect(packAll({ root: testFile, out: join(testFile, '.pack') }).faults).toEqual([
      { package: '@lugos/a', fault: 'dist/index.test.js is a test file' },
    ])
  })
})
