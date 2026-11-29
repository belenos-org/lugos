// SPDX-License-Identifier: CECILL-C
// Dependency-graph check against dependency-graph.json (ADR 0001, section 7).
import { readdir, readFile } from 'node:fs/promises'
import { join, posix, relative, sep } from 'node:path'

export type Graph = { packages: Record<string, { lugos: string[]; external: string[] }> }
export type Manifest = {
  name?: string
  exports?: unknown
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}
export type WorkspacePackage = {
  name: string
  manifest: Manifest
  files: { path: string; content: string }[]
}
export type GraphViolation = { package: string; reason: string }

const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)\1/g
const SOURCE_FILE = /\.(?:[cm]?ts|[cm]?js)$/
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage'])

/** The package part of a bare specifier: `zod/v4` -> `zod`, `@scope/pkg/sub` -> `@scope/pkg`. */
const packageOf = (specifier: string): string => {
  const [first = '', second = ''] = specifier.split('/')
  return first.startsWith('@') ? `${first}/${second}` : first
}

const lugosName = (specifier: string): { name: string; subpath: string } => {
  const [scope = '', name = '', ...rest] = specifier.split('/')
  return { name: `${scope}/${name}`, subpath: rest.join('/') }
}

const exportsSubpath = (manifest: Manifest | undefined, subpath: string): boolean => {
  const exports = manifest?.exports
  return typeof exports === 'object' && exports !== null && `./${subpath}` in exports
}

export function checkGraph(graph: Graph, packages: readonly WorkspacePackage[]): GraphViolation[] {
  const violations: GraphViolation[] = []
  const manifests = new Map(packages.map((p) => [p.name, p.manifest]))

  for (const { name, manifest, files } of packages) {
    const allowed = graph.packages[name]
    const report = (reason: string) => violations.push({ package: name, reason })
    if (!allowed) {
      report('not listed in dependency-graph.json (a new package needs an ADR)')
      continue
    }
    const isAllowedEdge = (dependency: string) =>
      dependency.startsWith('@lugos/')
        ? allowed.lugos.includes(dependency)
        : allowed.external.includes(dependency)

    for (const field of DEPENDENCY_FIELDS) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!isAllowedEdge(dependency)) report(`dependency on ${dependency} is not an allowed edge`)
      }
    }

    const declared = new Set(
      DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})),
    )

    for (const { path, content } of files) {
      for (const match of content.matchAll(IMPORT_SPECIFIER)) {
        const specifier = match[2] ?? ''
        if (specifier.startsWith('.')) {
          const resolved = posix.normalize(posix.join(posix.dirname(path), specifier))
          if (resolved.startsWith('..')) {
            report(`${path} imports ${specifier}, outside its package`)
          }
        } else if (specifier.startsWith('@lugos/')) {
          const target = lugosName(specifier)
          if (target.name === name) continue
          if (!isAllowedEdge(target.name)) {
            report(`${path} imports ${specifier}, which is not an allowed edge`)
          } else if (
            target.subpath &&
            !exportsSubpath(manifests.get(target.name), target.subpath)
          ) {
            report(`${path} imports ${specifier}, which ${target.name} does not export`)
          }
        } else if (path.startsWith('src/') && !specifier.startsWith('node:')) {
          // Published code may only import allowed, declared third-party packages.
          // Tests may use the workspace's development tools.
          const dependency = packageOf(specifier)
          if (!isAllowedEdge(dependency)) {
            report(`${path} imports ${specifier}, which is not an allowed edge`)
          } else if (!declared.has(dependency)) {
            report(`${path} imports ${specifier}, which package.json does not declare`)
          }
        }
      }
    }
  }
  return violations
}

async function sourceFiles(directory: string, root: string): Promise<WorkspacePackage['files']> {
  const files: WorkspacePackage['files'] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...(await sourceFiles(absolute, root)))
    } else if (SOURCE_FILE.test(entry.name)) {
      const path = relative(root, absolute).split(sep).join('/')
      files.push({ path, content: await readFile(absolute, 'utf8') })
    }
  }
  return files
}

/** Reads every `packages/*` manifest and its source files (dependencies and outputs excluded). */
export async function scanWorkspace(root: string): Promise<WorkspacePackage[]> {
  const packagesDirectory = join(root, 'packages')
  const packages: WorkspacePackage[] = []
  for (const entry of await readdir(packagesDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const directory = join(packagesDirectory, entry.name)
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as Manifest
    packages.push({
      name: manifest.name ?? entry.name,
      manifest,
      files: await sourceFiles(directory, directory),
    })
  }
  return packages
}
