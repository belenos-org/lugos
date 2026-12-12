// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// ADR 0023: each port declares the reference pin it follows (Cargo `[package.metadata.lugos]`,
// Python `[project.urls] Conformance`), and docs/compatibility.md is generated from the pin, the
// parity maps, the manifests and the data corpus (`bun scripts/compatibility.ts --write`).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { corpusEntries, RELEASES } from './corpus.ts'
import { parseParityMap } from './parity.ts'

/** One port's line of the matrix. */
export type LanguageStatus = {
  readonly language: string
  readonly version: string
  readonly registry: string
  /** The pin a published release follows, when `version` is published; else the current pin. */
  readonly follows?: string
  /** The entries ported and the total; `null` for a published release the tree has moved past. */
  readonly ported: number | null
  readonly total: number
  readonly divergences: readonly string[]
}

/** A release whose data the corpus keeps: its run records, and its sealed store if `sealed`. */
export type CorpusRelease = {
  readonly name: string
  readonly version: string
  readonly sealed: boolean
}

/** "a", "a and b", "a, b and c". */
const listOf = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/** The data promise: what the corpus holds and the interop stage reads, and nothing more. */
function dataPromise(corpus: readonly CorpusRelease[]): string {
  if (corpus.length === 0) {
    return 'Data written by an older release is not promised before 1.0.'
  }
  const named = (sealed: boolean) =>
    listOf(
      corpus
        .filter((release) => release.sealed === sealed)
        .map((release) => `${release.name} ${release.version}`),
    )
  const wrote = [
    ...(corpus.some((release) => !release.sealed)
      ? [`the run records that ${named(false)} wrote`]
      : []),
    ...(corpus.some((release) => release.sealed)
      ? [`the run records and sealed stores that ${named(true)} wrote`]
      : []),
  ].join(', and ')
  return `\n- **Data written by a published release:** the current code of the three languages resumes ${wrote}, which the [data corpus](../conformance/corpus/) keeps; the \`interop\` stage tests it at every commit. Data written by any other release is not promised before 1.0.`
}

/**
 * What reads a record with media (ADR 0025 §8, ADR 0026): the published ports, which predate their
 * port, refuse it, and the repository's code of the three languages reads it, which
 * `scripts/test/m20-python.check.ts`, `m20-rust.check.ts` and the `interop` stage test.
 */
const MEDIA_PROMISE =
  "- **Images, files and tool content:** Python 0.1.0 and Rust 0.1.1 refuse a run record that holds an image part, a file part or tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), without resuming it; the repository's code reads it in the three languages ([ADR 0026](decisions/0026-media-ports-python-rust.md)), which `py-check`, `rs-check` and the `interop` stage test at every commit with the records of `conformance/fixtures/media/`."

/** The repository's conformance folder at a commit, which a Python distribution links. */
export const conformanceUrl = (pin: string): string =>
  `https://github.com/belenos-org/lugos/tree/${pin}/conformance`

/** The body of a TOML table, up to the next table header. */
const table = (text: string, name: string): string | undefined =>
  new RegExp(`^\\[${name.replace(/\./g, '\\.')}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(
    text,
  )?.[1]

/** The problems of a crate manifest's declared reference against the pin. */
export function cargoReferenceProblems(path: string, manifest: string, pin: string): string[] {
  const body = table(manifest, 'package.metadata.lugos')
  const reference = body && /^reference\s*=\s*"([^"]*)"/m.exec(body)?.[1]
  if (!reference) return [`${path}: declares no [package.metadata.lugos] reference (ADR 0023)`]
  return reference === pin
    ? []
    : [`${path}: follows reference ${reference}, but conformance/pin.json names ${pin}`]
}

/** The problems of a pyproject's `Conformance` URL against the pin. */
export function pyprojectReferenceProblems(path: string, pyproject: string, pin: string): string[] {
  const urls = table(pyproject, 'project.urls') ?? ''
  const value = /^Conformance\s*=\s*"([^"]*)"/m.exec(urls)?.[1]
  return value === conformanceUrl(pin)
    ? []
    : [`${path}: [project.urls] Conformance is not "${conformanceUrl(pin)}"`]
}

/** The problems of a wheel's METADATA, whose `Conformance` Project-URL must name the pin. */
export function wheelReferenceProblems(wheel: string, metadata: string, pin: string): string[] {
  const line = `Project-URL: Conformance, ${conformanceUrl(pin)}`
  return metadata.split('\n').some((entry) => entry.trim() === line)
    ? []
    : [`${wheel}: METADATA lacks ${line}`]
}

/** A manifest whose declared reference names `pin` (the pin move runs it through `--write`). */
export function withReference(kind: 'cargo' | 'python', text: string, pin: string): string {
  return kind === 'cargo'
    ? text.replace(/^(reference\s*=\s*")[^"]*(")/m, `$1${pin}$2`)
    : text.replace(/^(Conformance\s*=\s*")[^"]*(")/m, `$1${conformanceUrl(pin)}$2`)
}

/** The text of docs/compatibility.md. */
export function compatibilityMarkdown(
  pin: string,
  reference: string,
  ports: readonly LanguageStatus[],
  corpus: readonly CorpusRelease[] = [],
): string {
  const rows = ports.map((port) =>
    port.ported === null
      ? `| ${port.language} | ${port.version} | ${port.registry} | \`${port.follows ?? pin}\` | — | — |`
      : `| ${port.language} | ${port.version} | ${port.registry} | \`${port.follows ?? pin}\` | ${port.ported} of ${port.total} | ${port.divergences.length === 0 ? 'none' : port.divergences.join(', ')} |`,
  )
  return `# Compatibility across languages

<!-- generated by \`bun scripts/compatibility.ts --write\` from conformance/pin.json, the parity maps and the manifests; do not edit -->

TypeScript is the reference. Python and Rust are independent implementations, tested against the reference's test files at a pinned commit, the conformance pin. Each has its own version line until the three reach 1.0.0 together ([ADR 0023](decisions/0023-multi-language-release-policy.md), [versioning](versioning.md)).

| Language | Version | Registry | Follows the reference at | Reference entries ported | Divergences in its parity map |
|---|---|---|---|---|---|
| TypeScript (reference) | ${reference} | npm | itself | — | — |
${rows.join('\n')}

- **Version** is the version in the repository. A pre-release number (\`0.2.0-dev\`, \`0.2.0.dev0\`) is on no registry: right after a release the repository moves to the next version's pre-release, the release commit drops the suffix, and the row of the release it moved past keeps that release's pin ([versioning](versioning.md#python-and-rust)).
- **Follows the reference at** is, for a version already published, the pin that release was built at, which a pin move does not change; for an unreleased version, the pin the repository's manifests declare ([conformance/pin.json](../conformance/pin.json): \`${pin}\`). The entries ported and the divergences are the repository's; a published release the repository has moved past keeps its row with its pin, and its counts are in its language's changelog ([Python](../python/CHANGELOG.md), [Rust](../rust/CHANGELOG.md)).
- **Reference entries ported** counts the reference's test entries the port runs under the same title ([Python map](../conformance/parity/python.md), [Rust map](../conformance/parity/rust.md)). The divergences are explained in [divergences.md](../conformance/divergences.md).
- **Data across languages:** releases that follow the same pin read each other's run records and sealed stores; the \`interop\` stage tests it at every commit.${corpus.length === 0 ? ' ' : ''}${dataPromise(corpus)}
${MEDIA_PROMISE}
`
}

/**
 * The ports' divergence ids, in numeric order: those the gaps of their parity map cite, and those of
 * the map's line `Divergences that no entry shows: …`, whose cases are not reference test entries.
 */
const divergencesOf = (map: string): string[] =>
  [
    ...new Set(
      [
        ...parseParityMap(map).rows.flatMap((row) => row.gaps.map((gap) => gap.reason)),
        /^Divergences that no entry shows: .*$/m.exec(map)?.[0] ?? '',
      ].flatMap((text) => [...text.matchAll(/D-\d+/g)].map((match) => match[0])),
    ),
  ].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))

/** docs/compatibility.md as the generator writes it for the tree at `root`. */
export async function readCompatibility(root: string): Promise<string> {
  const read = (path: string) => readFile(join(root, path), 'utf8')
  const pin = JSON.parse(await read('conformance/pin.json')).commit as string
  const reference = JSON.parse(await read('typescript/packages/core/package.json'))
    .version as string
  const port = async (
    language: string,
    registry: string,
    version: string,
  ): Promise<LanguageStatus> => {
    const map = await read(`conformance/parity/${language.toLowerCase()}.md`)
    const { rows } = parseParityMap(map)
    const follows = RELEASES.find(
      (release) => release.name === language && release.version === version,
    )?.pin
    const published = RELEASES.some(
      (release) => release.name === language && release.version === version,
    )
    return {
      language,
      version,
      registry: published ? registry : `none yet (${registry} at release)`,
      ...(follows ? { follows } : {}),
      ported: rows.reduce((sum, row) => sum + row.ported, 0),
      total: rows
        .filter((row) => row.file.endsWith('.test.ts'))
        .reduce((sum, row) => sum + row.total, 0),
      divergences: divergencesOf(map),
    }
  }
  const python =
    /^version\s*=\s*"([^"]+)"/m.exec(await read('python/core/pyproject.toml'))?.[1] ?? ''
  const rust =
    /\[workspace\.package\]\nversion\s*=\s*"([^"]+)"/.exec(await read('rust/Cargo.toml'))?.[1] ?? ''
  const entries = corpusEntries(root)
  const corpus = RELEASES.flatMap((release) => {
    const entry = entries.find((each) => each.id === release.id)
    return entry === undefined
      ? []
      : [{ name: release.name, version: release.version, sealed: entry.sealed }]
  })
  // A published release the tree has moved past (to the next pre-release) keeps a row of its own.
  const passed = (name: string, registry: string, version: string): LanguageStatus[] =>
    RELEASES.filter((release) => release.name === name && release.version !== version).map(
      (release) => ({
        language: name,
        version: release.version,
        registry,
        ...(release.pin === null ? {} : { follows: release.pin }),
        ported: null,
        total: 0,
        divergences: [],
      }),
    )
  return compatibilityMarkdown(
    pin,
    reference,
    [
      ...passed('Python', 'PyPI', python),
      await port('Python', 'PyPI', python),
      ...passed('Rust', 'crates.io', rust),
      await port('Rust', 'crates.io', rust),
    ],
    corpus,
  )
}
