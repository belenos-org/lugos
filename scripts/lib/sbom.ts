// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// CycloneDX 1.6 SBOMs of the packages, from bun.lock only (ADR 0013, section 6). A package's
// closure is its transitive `dependencies` and required `peerDependencies`, `@lugos/*` included,
// optional peers and optional dependencies excluded. Each licence is read from that version's own
// package.json, in the store (`node_modules/.bun/`) or in the workspace. No timestamp and no
// serial number: the same lockfile gives the same bytes.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Manifest = {
  readonly dependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly optionalPeers?: readonly string[]
}
type Workspace = { readonly name: string; readonly version: string; readonly path: string }
type Entry = { readonly name: string; readonly version: string; readonly workspace: string | null }

export type Lock = {
  readonly workspaces: ReadonlyMap<string, Workspace & { readonly manifest: Manifest }>
  /** bun.lock's `packages`, by key: a name, or a path of names for a nested resolution. */
  readonly packages: ReadonlyMap<string, Entry & { readonly manifest: Manifest }>
}

export type ClosureComponent = {
  readonly name: string
  readonly version: string
  readonly purl: string
  readonly licence: unknown
  /** The purls of the components this one needs, sorted. */
  readonly dependsOn: readonly string[]
}
export type Closure = { readonly root: ClosureComponent; readonly components: ClosureComponent[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toManifest = (value: unknown): Manifest => {
  if (!isRecord(value)) return {}
  const strings = (field: unknown): Record<string, string> =>
    isRecord(field)
      ? Object.fromEntries(
          Object.entries(field).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string',
          ),
        )
      : {}
  return {
    dependencies: strings(value.dependencies),
    peerDependencies: strings(value.peerDependencies),
    optionalPeers: Array.isArray(value.optionalPeers)
      ? value.optionalPeers.filter((name): name is string => typeof name === 'string')
      : [],
  }
}

/** `name@version` with a scoped name: the version starts after the last `@`. */
const splitResolved = (resolved: string): { name: string; version: string } => {
  const at = resolved.lastIndexOf('@')
  return { name: resolved.slice(0, at), version: resolved.slice(at + 1) }
}

/** Parses bun.lock (JSON with trailing commas). */
export function parseLock(text: string): Lock {
  const json: unknown = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'))
  if (!isRecord(json)) throw new Error('bun.lock: not an object')
  const workspaces = new Map<string, Workspace & { manifest: Manifest }>()
  for (const [path, value] of Object.entries(isRecord(json.workspaces) ? json.workspaces : {})) {
    if (path === '' || !isRecord(value) || typeof value.name !== 'string') continue
    const version = typeof value.version === 'string' ? value.version : '0.0.0'
    workspaces.set(value.name, { name: value.name, version, path, manifest: toManifest(value) })
  }
  const packages = new Map<string, Entry & { manifest: Manifest }>()
  for (const [key, value] of Object.entries(isRecord(json.packages) ? json.packages : {})) {
    if (!Array.isArray(value) || typeof value[0] !== 'string') continue
    const { name, version } = splitResolved(value[0])
    const workspace = version.startsWith('workspace:') ? version.slice('workspace:'.length) : null
    packages.set(key, { name, version, workspace, manifest: toManifest(value[2]) })
  }
  return { workspaces, packages }
}

/** The workspace package names, sorted (`@lugos/*`). */
export const workspaceNames = (lock: Lock): string[] => [...lock.workspaces.keys()].sort()

export function workspaceDirectory(lock: Lock, name: string): string {
  const workspace = lock.workspaces.get(name)
  if (workspace === undefined) throw new Error(`sbom: ${name} is not a workspace package`)
  return workspace.path
}

/** The Package URL of an npm package; the scope's `@` is percent-encoded. */
export const purlOf = (name: string, version: string): string =>
  `pkg:npm/${name.replace(/^@/, '%40')}@${version}`

/** The names a manifest needs at run time: `dependencies`, then the peers that are not optional. */
const runtimeNames = (manifest: Manifest): string[] => {
  const optional = new Set(manifest.optionalPeers ?? [])
  const peers = Object.keys(manifest.peerDependencies ?? {}).filter((name) => !optional.has(name))
  return [...new Set([...Object.keys(manifest.dependencies ?? {}), ...peers])]
}

type Node = { readonly name: string; readonly version: string; readonly manifest: Manifest }

/**
 * Resolves `name` as bun.lock does for the package at `chain` (its key as a list of names): the
 * nested key `a/b/name` first, then each shorter prefix, then the root key `name`.
 */
function resolve(lock: Lock, chain: readonly string[], name: string): [Node, string[]] {
  for (let length = chain.length; length >= 0; length--) {
    const prefix = chain.slice(0, length)
    const entry = lock.packages.get([...prefix, name].join('/'))
    if (entry === undefined) continue
    if (entry.workspace !== null) {
      const workspace = [...lock.workspaces.values()].find((w) => w.path === entry.workspace)
      if (workspace === undefined) throw new Error(`sbom: no workspace at ${entry.workspace}`)
      return [workspace, [name]]
    }
    return [entry, [...prefix, name]]
  }
  throw new Error(`sbom: ${name}, needed by ${chain.join('/') || 'the root'}, is not in bun.lock`)
}

/** The version bun.lock resolves for dependency `name` of workspace package `workspace`. */
export const resolvedVersion = (lock: Lock, workspace: string, name: string): string =>
  resolve(lock, [workspace], name)[0].version

/** The closure of workspace package `name`, with each component's licence from `licenceOf`. */
export function closureOf(
  lock: Lock,
  name: string,
  licenceOf: (name: string, version: string) => unknown,
): Closure {
  const workspace = lock.workspaces.get(name)
  if (workspace === undefined) throw new Error(`sbom: ${name} is not a workspace package`)
  const edges = new Map<string, Set<string>>()
  const nodes = new Map<string, Node>()
  const visited = new Set<string>()
  const visit = (node: Node, chain: readonly string[]): string => {
    const purl = purlOf(node.name, node.version)
    const key = chain.join('/')
    if (visited.has(key)) return purl
    visited.add(key)
    nodes.set(purl, node)
    const needs = edges.get(purl) ?? new Set<string>()
    edges.set(purl, needs)
    for (const dependency of runtimeNames(node.manifest)) {
      const [child, childChain] = resolve(lock, chain, dependency)
      needs.add(visit(child, childChain))
    }
    return purl
  }
  const rootPurl = visit(workspace, [name])
  const component = (purl: string, node: Node): ClosureComponent => ({
    name: node.name,
    version: node.version,
    purl,
    licence: licenceOf(node.name, node.version),
    dependsOn: [...(edges.get(purl) ?? [])].sort(),
  })
  return {
    root: component(rootPurl, workspace),
    components: [...nodes]
      .filter(([purl]) => purl !== rootPurl)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([purl, node]) => component(purl, node)),
  }
}

/**
 * The store directories of `name@version` under `root/node_modules/.bun/`: one per peer variant
 * (`name@version` or `name@version+<hash>`, the scope's `/` written `+`), each the package itself.
 */
export function storeDirectories(root: string, name: string, version: string): string[] {
  const prefix = `${name.replace('/', '+')}@${version}`
  const entries = readdirSync(join(root, 'node_modules/.bun'))
  return entries
    .filter(
      (entry) =>
        entry.startsWith(prefix) &&
        (entry === prefix || /^\+[0-9a-f]+$/.test(entry.slice(prefix.length))),
    )
    .sort()
    .map((entry) => join(root, 'node_modules/.bun', entry, 'node_modules', name))
}

/** Reads the `license` of each version's own package.json: the workspace's, or the store's. */
export const storeLicences =
  (root: string, lock: Lock) =>
  (name: string, version: string): unknown => {
    const workspace = lock.workspaces.get(name)
    const directory =
      workspace?.version === version
        ? join(root, workspace.path)
        : storeDirectories(root, name, version)[0]
    if (directory === undefined) {
      throw new Error(`sbom: ${name}@${version} is not installed under node_modules/.bun`)
    }
    const manifest: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    return isRecord(manifest) ? manifest.license : undefined
  }

/** One SPDX identifier goes in `license.id`; an expression in `expression`; anything else, none. */
const licensesOf = (licence: unknown): object => {
  if (typeof licence !== 'string' || licence === '') return {}
  return /^[A-Za-z0-9.+-]+$/.test(licence)
    ? { licenses: [{ license: { id: licence } }] }
    : { licenses: [{ expression: licence }] }
}

const cycloneDxComponent = (component: ClosureComponent): object => ({
  type: 'library',
  'bom-ref': component.purl,
  name: component.name,
  version: component.version,
  purl: component.purl,
  ...licensesOf(component.licence),
})

/** The CycloneDX 1.6 document of a closure. */
export function toCycloneDx(closure: Closure): object {
  const all = [closure.root, ...closure.components]
  return {
    $schema: 'http://cyclonedx.org/schema/bom-1.6.schema.json',
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: { component: cycloneDxComponent(closure.root) },
    components: closure.components.map(cycloneDxComponent),
    dependencies: all.map((component) => ({
      ref: component.purl,
      dependsOn: [...component.dependsOn],
    })),
  }
}

export const serializeBom = (bom: object): string => `${JSON.stringify(bom, null, 2)}\n`

/** Writes each package's `sbom.cdx.json` from bun.lock and the store, just before packing. */
export function writeSboms(root: string): string[] {
  const lock = parseLock(readFileSync(join(root, 'bun.lock'), 'utf8'))
  const licenceOf = storeLicences(root, lock)
  return workspaceNames(lock).map((name) => {
    const path = join(root, workspaceDirectory(lock, name), 'sbom.cdx.json')
    writeFileSync(path, serializeBom(toCycloneDx(closureOf(lock, name, licenceOf))))
    return path
  })
}
