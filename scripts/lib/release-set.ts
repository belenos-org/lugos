// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The release set of a language implementation (decisions, 11 Dec, "Maintainer: decisions on the
// review follow-ups"): a Python distribution or a Rust crate is published when it is ready (a
// workspace member, which `py-pack` or `rs-pack` builds and tests), declares the conformance pin,
// and its parity map covers its TypeScript counterpart at that pin with no open divergence (ADR
// 0018 §4): no `pending` gap, no `out-of-scope` row, and every `divergence D-n` naming a row of
// conformance/divergences.md that is not closed. A package whose lugos dependency is held is held
// too. docs/releasing.md carries the list and the commands in blocks this module writes.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseParityMap } from './parity.ts'
import { tomlTable } from './spdx-languages.ts'

export type Language = 'python' | 'rust'
export type Member = { readonly directory: string; readonly manifest: string }
export type ReleaseInput = {
  readonly language: Language
  readonly members: readonly Member[]
  readonly parityMap: string
  readonly divergences: string
  readonly pin: string
}
export type Held = { readonly name: string; readonly reasons: readonly string[] }
export type ReleaseSet = {
  readonly language: Language
  readonly members: number
  /** The packages published, each after the lugos packages it depends on. */
  readonly publish: readonly string[]
  readonly held: readonly Held[]
}

/** The reference packages a member ports, beyond its own name: Python's `ag-ui` ports `elysia`. */
const COUNTERPARTS: Readonly<Record<Language, Readonly<Record<string, readonly string[]>>>> = {
  python: { 'ag-ui': ['ag-ui', 'elysia'] },
  rust: {},
}

const MANIFEST: Readonly<Record<Language, string>> = {
  python: 'pyproject.toml',
  rust: 'Cargo.toml',
}

/** The value of `key = "..."` in a table's lines. */
const stringKey = (lines: readonly string[], key: string): string | undefined =>
  lines
    .map((line) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)?.[1])
    .find((value) => value !== undefined)

const nameOf = (language: Language, member: Member): string =>
  stringKey(tomlTable(member.manifest, language === 'python' ? 'project' : 'package'), 'name') ??
  `lugos-${member.directory}`

/** The pin a manifest declares: the crate's `reference`, the distribution's Conformance URL. */
function declaredPin(language: Language, manifest: string): string | undefined {
  if (language === 'rust')
    return stringKey(tomlTable(manifest, 'package.metadata.lugos'), 'reference')
  const url = stringKey(tomlTable(manifest, 'project.urls'), 'Conformance')
  return url === undefined ? undefined : /\/tree\/([^/]+)\/conformance$/.exec(url)?.[1]
}

/** The lugos packages a manifest requires: Python's dependencies, Rust's and its dev-dependencies. */
function lugosDependencies(language: Language, manifest: string): string[] {
  if (language === 'python') {
    const project = tomlTable(manifest, 'project').join('\n')
    const array = /^\s*dependencies\s*=\s*\[([^\]]*)\]/m.exec(project)?.[1] ?? ''
    return [...array.matchAll(/"(lugos-[a-z0-9-]+)/g)].map((match) => match[1] ?? '')
  }
  return ['dependencies', 'dev-dependencies'].flatMap((table) =>
    tomlTable(manifest, table).flatMap((line) => {
      const name = /^\s*(lugos-[a-z0-9-]+)\s*=/.exec(line)?.[1]
      return name === undefined ? [] : [name]
    }),
  )
}

/** The divergence rows, each with whether it is closed. */
function divergenceRows(text: string): Map<string, boolean> {
  const rows = new Map<string, boolean>()
  for (const match of text.matchAll(/^\| (D-\d+) \| (.*)$/gm)) {
    rows.set(match[1] ?? '', /^(?:\*\*)?Closed\b/.test(match[2] ?? ''))
  }
  return rows
}

/** Why a member's map does not cover its counterparts, from the parity map's rows. */
function coverageReasons(
  counterparts: readonly string[],
  rows: ReturnType<typeof parseParityMap>['rows'],
  divergences: Map<string, boolean>,
): string[] {
  const reasons: string[] = []
  for (const counterpart of counterparts) {
    const own = rows.filter(
      (row) =>
        row.file === `packages/${counterpart}` || row.file.startsWith(`packages/${counterpart}/`),
    )
    if (own.length === 0) reasons.push(`the parity map has no row of packages/${counterpart}`)
    else if (own.some((row) => row.gaps.some((gap) => gap.reason === 'out-of-scope'))) {
      reasons.push(`the parity map keeps packages/${counterpart} out of scope`)
    }
    for (const row of own) {
      for (const gap of row.gaps) {
        const where = `${row.file}: ${JSON.stringify(gap.title)}`
        const pending = /^pending (T\d+[a-z]?)$/.exec(gap.reason)
        const divergence = /^divergence (D-\d+)$/.exec(gap.reason)
        if (pending) reasons.push(`${where} is pending ${pending[1]}`)
        else if (divergence) {
          const id = divergence[1] ?? ''
          const closed = divergences.get(id)
          if (closed === undefined)
            reasons.push(`${where} cites ${id}, which is not a divergence row`)
          else if (closed) reasons.push(`${where} cites ${id}, which is closed`)
        }
      }
    }
  }
  return reasons
}

/** The release set of one language, from its members, its parity map and the divergences. */
export function releaseSet(input: ReleaseInput): ReleaseSet {
  const { language } = input
  const { rows } = parseParityMap(input.parityMap)
  const divergences = divergenceRows(input.divergences)
  const members = input.members.map((member) => {
    const name = nameOf(language, member)
    const reasons: string[] = []
    const pin = declaredPin(language, member.manifest)
    if (pin === undefined) reasons.push('declares no conformance pin')
    else if (pin !== input.pin) reasons.push(`declares the pin ${pin}, not ${input.pin}`)
    const counterparts = COUNTERPARTS[language][member.directory] ?? [member.directory]
    reasons.push(...coverageReasons(counterparts, rows, divergences))
    return { name, reasons, dependencies: lugosDependencies(language, member.manifest) }
  })
  const byName = new Map(members.map((member) => [member.name, member]))
  // A member is held when it has a reason or when a lugos dependency is held, which the graph may
  // reach in any order: repeat until nothing changes.
  const held = new Set(members.filter((member) => member.reasons.length > 0).map((m) => m.name))
  const blocking = (member: (typeof members)[number]) =>
    member.dependencies.filter((dep) => held.has(dep) || !byName.has(dep))
  for (let changed = true; changed; ) {
    changed = false
    for (const member of members) {
      if (held.has(member.name) || blocking(member).length === 0) continue
      held.add(member.name)
      changed = true
    }
  }
  const dependencyReasons = new Map(
    members.map((member) => [
      member.name,
      blocking(member).map((dep) =>
        byName.has(dep) ? `depends on ${dep}, which is held` : `depends on ${dep}, not a member`,
      ),
    ]),
  )
  const publish: string[] = []
  const placed = new Set<string>()
  const ready = members.filter((member) => !held.has(member.name))
  while (publish.length < ready.length) {
    const next = ready.find(
      (member) => !placed.has(member.name) && member.dependencies.every((dep) => placed.has(dep)),
    )
    if (next === undefined) break
    publish.push(next.name)
    placed.add(next.name)
  }
  return {
    language,
    members: members.length,
    publish,
    held: members
      .filter((member) => held.has(member.name))
      .map((member) => ({
        name: member.name,
        reasons: [...member.reasons, ...(dependencyReasons.get(member.name) ?? [])],
      })),
  }
}

/** The members of a language's workspace, in its declared order. */
async function workspaceMembers(root: string, language: Language): Promise<Member[]> {
  const workspace = await readFile(
    join(root, language, language === 'python' ? 'pyproject.toml' : 'Cargo.toml'),
    'utf8',
  )
  const table = language === 'python' ? 'tool.uv.workspace' : 'workspace'
  const array = /^\s*members\s*=\s*\[([^\]]*)\]/m.exec(tomlTable(workspace, table).join('\n'))
  const directories = [...(array?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '')
  return Promise.all(
    directories.map(async (directory) => ({
      directory,
      manifest: await readFile(join(root, language, directory, MANIFEST[language]), 'utf8'),
    })),
  )
}

/** The release set of a language in the tree at `root`. */
export async function readReleaseSet(root: string, language: Language): Promise<ReleaseSet> {
  const read = (path: string) => readFile(join(root, path), 'utf8')
  return releaseSet({
    language,
    members: await workspaceMembers(root, language),
    parityMap: await read(`conformance/parity/${language}.md`),
    divergences: await read('conformance/divergences.md'),
    pin: (JSON.parse(await read('conformance/pin.json')) as { commit: string }).commit,
  })
}

/** A fenced block indented to sit inside an item of the numbered steps. */
const code = (lines: readonly string[]): string =>
  ['```sh', ...lines, '```'].map((line) => `   ${line}`).join('\n')
const names = (list: readonly string[]): string => list.map((name) => `\`${name}\``).join(', ')

function listBlock(set: ReleaseSet, noun: string): string {
  const held =
    set.held.length === 0
      ? 'None is held back.'
      : `Held back: ${set.held.map((entry) => `\`${entry.name}\` (${entry.reasons.join('; ')})`).join(', ')}.`
  return `The rule gives ${set.publish.length} of the ${set.members} ${noun}, in publication order: ${names(set.publish)}. ${held}`
}

const RUST_RUN = (extra: string) =>
  `podman run --rm ${extra}-e CARGO_HOME=/app/.cache/cargo -e CARGO_TARGET_DIR=/app/.cache/publish -v "$PWD:/app:Z" \\`

/** The blocks of docs/releasing.md, by name: each language's list and its commands. */
export function releaseBlocks(sets: Readonly<Record<Language, ReleaseSet>>): Map<string, string> {
  const { python, rust } = sets
  const excludes = rust.held.map((entry) => ` --exclude ${entry.name}`).join('')
  return new Map([
    ['python-list', listBlock(python, 'Python distributions')],
    [
      'python-build',
      code([
        "UV_IMAGE=$(grep '^UV311_IMAGE=' scripts/ci-local.sh | cut -d\"'\" -f2)",
        'rm -rf .cache/pypi-dist',
        'podman run --rm -e UV_CACHE_DIR=/app/.cache/uv -v "$PWD:/app:Z" -w /app/python "$UV_IMAGE" \\',
        `  sh -c 'for name in ${python.publish.join(' ')}; do`,
        '    uv build --package "$name" --out-dir /app/.cache/pypi-dist || exit 1',
        "  done && uvx twine check --strict /app/.cache/pypi-dist/*'",
        'sha256sum .cache/pypi-dist/* > .cache/pypi-dist.sha256',
      ]),
    ],
    [
      'python-publish',
      code([
        'sha256sum -c .cache/pypi-dist.sha256',
        "read -rsp 'PyPI token: ' UV_PUBLISH_TOKEN; echo; export UV_PUBLISH_TOKEN",
        ...python.publish.map(
          (name) =>
            `uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/${name.replaceAll('-', '_')}-*`,
        ),
        'unset UV_PUBLISH_TOKEN',
      ]),
    ],
    ['rust-list', listBlock(rust, 'crates')],
    [
      'rust-dry-run',
      code([
        'test -z "$(git status --porcelain rust)" || { echo "rust/ has uncommitted changes"; exit 1; }',
        "RUST_IMAGE=$(podman images --format '{{.Repository}}:{{.Tag}}' | grep '^localhost/lugos-rust:1.100' | head -1)",
        RUST_RUN(''),
        `  -w /app/rust "$RUST_IMAGE" cargo publish --workspace${excludes} --locked --allow-dirty --dry-run`,
      ]),
    ],
    [
      'rust-publish',
      code([
        'CARGO_REGISTRY_TOKEN=$(cat ~/.config/lugos/crates-token) sh -c \\',
        `  'curl -s -H "Authorization: $CARGO_REGISTRY_TOKEN" https://crates.io/api/v1/me' | jq -r .user.login`,
        `CARGO_REGISTRY_TOKEN=$(cat ~/.config/lugos/crates-token) ${RUST_RUN('-e CARGO_REGISTRY_TOKEN ')}`,
        `  -w /app/rust "$RUST_IMAGE" cargo publish --workspace${excludes} --locked --allow-dirty`,
      ]),
    ],
  ])
}

const OPEN = (name: string) => `<!-- release-set:${name} -->`
const CLOSE = (name: string) => `<!-- /release-set:${name} -->`
/** A block: its opening marker, its body and its closing marker, the markers indented alike. */
const blockPattern = (name: string) =>
  new RegExp(`^( *)${OPEN(name)}\\n([\\s\\S]*?)\\n\\1${CLOSE(name)}$`, 'm')

/** The document with each block's body replaced by what `blocks` holds. */
export function withReleaseBlocks(markdown: string, blocks: Map<string, string>): string {
  let text = markdown
  for (const [name, body] of blocks) {
    text = text.replace(
      blockPattern(name),
      (_match, indent: string) => `${indent}${OPEN(name)}\n${body}\n${indent}${CLOSE(name)}`,
    )
  }
  return text
}

/** The blocks of the document that are missing or differ from `blocks`. */
export function releaseBlockProblems(
  path: string,
  markdown: string,
  blocks: Map<string, string>,
): string[] {
  return [...blocks].flatMap(([name, body]) => {
    const found = blockPattern(name).exec(markdown)
    if (!found) return [`${path}: no block release-set:${name}`]
    return found[2] === body
      ? []
      : [
          `${path}: the block release-set:${name} is not what \`bun scripts/release-set.ts --write\` writes`,
        ]
  })
}
