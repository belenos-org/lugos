// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The CycloneDX 1.6 SBOMs of the Python distributions and the Rust crates (ADR 0018, amendment of
// 2026-12-08), under the rules of ADR 0013, section 6: one closure per package, read from a lock
// only, each component with its purl, version and licence, the graph, and no timestamp. Python
// reads `python/uv.lock`: a distribution's `dependencies`, transitively, never a dependency group.
// Rust reads `cargo metadata --format-version 1`: the resolve through normal dependencies only,
// since dev and build dependencies are not shipped. The documents come from `toCycloneDx`.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { DistMetadata } from './licences-python.ts'
import { LICENCE_CLASSIFIERS, normalisePythonName } from './licences-python.ts'
import type { Closure, ClosureComponent } from './sbom.ts'
import { serializeBom, toCycloneDx } from './sbom.ts'

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Builds a closure from a node table: `children(key)` gives the keys each node needs. */
function closureFrom<Key>(
  root: Key,
  identify: (key: Key) => { name: string; version: string; purl: string; licence: unknown },
  children: (key: Key) => readonly Key[],
): Closure {
  const components = new Map<string, ClosureComponent>()
  const visit = (key: Key): string => {
    const { name, version, purl, licence } = identify(key)
    if (components.has(purl)) return purl
    const needs: string[] = []
    const component = { name, version, purl, licence, dependsOn: needs }
    components.set(purl, component)
    for (const child of children(key)) needs.push(visit(child))
    needs.splice(0, needs.length, ...[...new Set(needs)].sort(byText))
    return purl
  }
  const rootPurl = visit(root)
  const rootComponent = components.get(rootPurl)
  if (rootComponent === undefined) throw new Error(`sbom: ${rootPurl} has no component`)
  return {
    root: rootComponent,
    components: [...components.values()]
      .filter((component) => component.purl !== rootPurl)
      .sort((a, b) => byText(a.purl, b.purl)),
  }
}

// --- Python: python/uv.lock ---------------------------------------------------------------------

export type UvPackage = {
  readonly name: string
  readonly version: string
  /** The workspace folder of an editable member, relative to `python/`; null for a registry one. */
  readonly editable: string | null
  /** The `dependencies` of the package, each with the version uv wrote when several are locked. */
  readonly dependencies: readonly { readonly name: string; readonly version: string | null }[]
}

/** The `[[package]]` entries of a uv.lock, read as text (the image has no TOML parser to trust). */
export function parseUvLock(text: string): UvPackage[] {
  const packages: UvPackage[] = []
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const body = block.split(/^\[/m)[0] ?? ''
    const name = /^name\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    const version = /^version\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    if (name === undefined || version === undefined) continue
    const editable = /^source\s*=\s*\{\s*(?:editable|directory)\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    const list = /^dependencies\s*=\s*\[([\s\S]*?)^\]/m.exec(body)?.[1] ?? ''
    const dependencies = [...list.matchAll(/\{([^}]*)\}/g)].flatMap((match) => {
      const entry = match[1] ?? ''
      const dependency = /\bname\s*=\s*"([^"]+)"/.exec(entry)?.[1]
      if (dependency === undefined) return []
      const pinned = /\bversion\s*=\s*"([^"]+)"/.exec(entry)?.[1] ?? null
      return [{ name: normalisePythonName(dependency), version: pinned }]
    })
    packages.push({
      name: normalisePythonName(name),
      version,
      editable: editable ?? null,
      dependencies,
    })
  }
  return packages
}

/** The Package URL of a PyPI distribution: its normalised name, lower case with dashes. */
export const pypiPurl = (name: string, version: string): string =>
  `pkg:pypi/${normalisePythonName(name)}@${version}`

/** The licence of one distribution's METADATA: its expression, else its SPDX field or classifier. */
export function distLicence(dist: DistMetadata): string | undefined {
  if (dist.licenseExpression !== null) return dist.licenseExpression
  if (dist.license !== null && /^[A-Za-z0-9.+-]+( (AND|OR) [A-Za-z0-9.+-]+)*$/.test(dist.license))
    return dist.license
  const spdx = dist.classifiers.map((value) => LICENCE_CLASSIFIERS[value]).filter(Boolean)
  return spdx.length === 1 ? spdx[0] : undefined
}

/**
 * Reads each component's licence: a workspace member's from its own `pyproject.toml`, any other
 * from the METADATA installed in `dists` (python/.venv), where `install` put every locked package.
 */
export const uvLicences =
  (root: string, packages: readonly UvPackage[], dists: readonly DistMetadata[]) =>
  (name: string, version: string): string | undefined => {
    const entry = packages.find((p) => p.name === name && p.version === version)
    if (entry?.editable != null) {
      const text = readFileSync(join(root, 'python', entry.editable, 'pyproject.toml'), 'utf8')
      return /^license\s*=\s*"([^"]+)"/m.exec(text)?.[1]
    }
    const dist = dists.find((d) => d.name === name && d.version === version)
    return dist === undefined ? undefined : distLicence(dist)
  }

/** The workspace members of a uv.lock, sorted by name: the distributions lugos publishes. */
export const uvMembers = (packages: readonly UvPackage[]): string[] =>
  packages
    .filter((p) => p.editable !== null && p.name.startsWith('lugos-'))
    .map((p) => p.name)
    .sort(byText)

/** The closure of distribution `name`, its licences from `licenceOf`. */
export function pythonClosure(
  packages: readonly UvPackage[],
  name: string,
  licenceOf: (name: string, version: string) => unknown,
): Closure {
  const find = (wanted: string, version: string | null): UvPackage => {
    const matches = packages.filter(
      (p) => p.name === normalisePythonName(wanted) && (version === null || p.version === version),
    )
    if (matches.length !== 1) {
      throw new Error(
        `sbom: python/uv.lock has ${matches.length} entries for ${wanted}${version === null ? '' : `@${version}`}`,
      )
    }
    return matches[0] as UvPackage
  }
  return closureFrom(
    find(name, null),
    (entry) => ({
      name: entry.name,
      version: entry.version,
      purl: pypiPurl(entry.name, entry.version),
      licence: licenceOf(entry.name, entry.version),
    }),
    (entry) => entry.dependencies.map((dependency) => find(dependency.name, dependency.version)),
  )
}

/** The SBOM text of one Python distribution. */
export const pythonSbom = (
  packages: readonly UvPackage[],
  name: string,
  licenceOf: (name: string, version: string) => unknown,
): string => serializeBom(toCycloneDx(pythonClosure(packages, name, licenceOf)))

// --- Rust: cargo metadata -----------------------------------------------------------------------

type CargoMetadataPackage = {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly license: string | null
  readonly manifest_path: string
}
type CargoDependency = {
  readonly pkg: string
  readonly dep_kinds: readonly { readonly kind: string | null }[]
}
export type CargoMetadata = {
  readonly packages: readonly CargoMetadataPackage[]
  readonly workspace_members: readonly string[]
  readonly workspace_root: string
  readonly resolve: {
    readonly nodes: readonly { readonly id: string; readonly deps: readonly CargoDependency[] }[]
  }
}

/** The Package URL of a crate. */
export const cargoPurl = (name: string, version: string): string => `pkg:cargo/${name}@${version}`

/**
 * What the closure of a crate means, said in the SBOM: the resolve of `cargo metadata` unifies
 * features across the workspace and keeps every target's dependencies, so it can list more than
 * one build compiles.
 */
export const RUST_RESOLVE_NOTE =
  'The components are the cargo metadata resolve of the lugos workspace through normal dependencies (dev and build dependencies excluded). Features are unified across the workspace and every target platform is kept, and optional dependencies are listed whether or not their feature is enabled, so the list can be wider than what one build compiles.'

/** The workspace crates, by name, with their folder relative to the repository (`rust/<dir>`). */
export function cargoMembers(metadata: CargoMetadata): { name: string; directory: string }[] {
  const root = dirname(metadata.workspace_root)
  return metadata.packages
    .filter((p) => metadata.workspace_members.includes(p.id))
    .map((p) => ({ name: p.name, directory: relative(root, dirname(p.manifest_path)) }))
    .sort((a, b) => byText(a.name, b.name))
}

/** The closure of workspace crate `name` through normal dependencies; licences from the metadata. */
export function rustClosure(metadata: CargoMetadata, name: string): Closure {
  const packages = new Map(metadata.packages.map((p) => [p.id, p]))
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))
  const root = metadata.packages.find(
    (p) => p.name === name && metadata.workspace_members.includes(p.id),
  )
  if (root === undefined) throw new Error(`sbom: ${name} is not a crate of the workspace`)
  return closureFrom(
    root.id,
    (id) => {
      const entry = packages.get(id)
      if (entry === undefined) throw new Error(`sbom: cargo metadata has no package ${id}`)
      return {
        name: entry.name,
        version: entry.version,
        purl: cargoPurl(entry.name, entry.version),
        licence: entry.license ?? undefined,
      }
    },
    (id) =>
      (nodes.get(id)?.deps ?? [])
        .filter((dependency) => dependency.dep_kinds.some((kind) => kind.kind === null))
        .map((dependency) => dependency.pkg),
  )
}

/** The SBOM text of one crate, with the resolve note in `metadata.properties`. */
export function rustSbom(metadata: CargoMetadata, name: string): string {
  const bom = toCycloneDx(rustClosure(metadata, name)) as { metadata: object }
  return serializeBom({
    ...bom,
    metadata: {
      ...bom.metadata,
      properties: [{ name: 'lugos:closure', value: RUST_RESOLVE_NOTE }],
    },
  })
}

/** Writes `sbom.cdx.json` at the root of every workspace crate; returns the paths written. */
export function writeRustSboms(root: string, metadata: CargoMetadata): string[] {
  return cargoMembers(metadata).map(({ name, directory }) => {
    const path = join(root, directory, 'sbom.cdx.json')
    writeFileSync(path, rustSbom(metadata, name))
    return path
  })
}

// --- The wheel ----------------------------------------------------------------------------------

/** Where PEP 770 puts an SBOM in a wheel, for the dist-info folder `dist`. */
export const wheelSbomPath = (dist: string): string => `${dist}/sboms/sbom.cdx.json`

/**
 * The problems of a wheel's SBOM, from its file names and its RECORD text: the SBOM is at its
 * PEP 770 place, and RECORD lists it with a sha256 digest and a size.
 */
export function wheelSbomProblems(
  wheel: string,
  names: readonly string[],
  record: string,
): string[] {
  const dist = names.find((name) => /^[^/]+\.dist-info\/RECORD$/.test(name))?.split('/')[0]
  if (dist === undefined) return [`${wheel}: no .dist-info/RECORD`]
  const path = wheelSbomPath(dist)
  if (!names.includes(path)) return [`${wheel}: no ${path}`]
  const listed = record.split(/\r?\n/).some((line) => {
    const [file, hash, size] = line.split(',')
    return (
      file === path && /^sha256=[A-Za-z0-9_-]{43}$/.test(hash ?? '') && /^\d+$/.test(size ?? '')
    )
  })
  return listed ? [] : [`${wheel}: RECORD lists no digest and size for ${path}`]
}

/**
 * The Python program that puts an SBOM into a wheel: argv is the wheel and the SBOM file. It
 * writes the SBOM entry just before RECORD, appends its RECORD line (urlsafe sha256, no padding,
 * and the size), and rewrites the archive with the same entries in the same order, each with its
 * own date, mode and compression; the SBOM takes RECORD's. The same inputs give the same bytes.
 */
export const ADD_WHEEL_SBOM = `
import base64, hashlib, os, sys, zipfile
wheel, sbom = sys.argv[1], sys.argv[2]
data = open(sbom, "rb").read()
with zipfile.ZipFile(wheel) as z:
    infos = z.infolist()
    contents = [z.read(info) for info in infos]
record_index = next(i for i, info in enumerate(infos) if info.filename.endswith(".dist-info/RECORD"))
record_info = infos[record_index]
path = record_info.filename.rsplit("/", 1)[0] + "/sboms/sbom.cdx.json"
if any(info.filename == path for info in infos):
    sys.exit(path + " is already in the wheel")
digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
record = contents[record_index].decode()
if not record.endswith("\\n"):
    record += "\\n"
lines = record.splitlines(keepends=True)
own = [line for line in lines if line.startswith(record_info.filename + ",")]
others = [line for line in lines if not line.startswith(record_info.filename + ",")]
contents[record_index] = "".join(others + [f"{path},sha256={digest},{len(data)}\\n"] + own).encode()
entry = zipfile.ZipInfo(path, date_time=record_info.date_time)
entry.external_attr = record_info.external_attr
entry.compress_type = record_info.compress_type
entry.create_system = record_info.create_system
infos.insert(record_index, entry)
contents.insert(record_index, data)
temporary = wheel + ".sbom"
with zipfile.ZipFile(temporary, "w") as out:
    for info, content in zip(infos, contents):
        copy = zipfile.ZipInfo(info.filename, date_time=info.date_time)
        copy.external_attr = info.external_attr
        copy.compress_type = info.compress_type
        copy.create_system = info.create_system
        out.writestr(copy, content)
os.replace(temporary, wheel)
`
