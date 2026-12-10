// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The A2UI fixtures (ADR 0024, section 7; FR-PRO4, FR-PRO5, FR-PRO6), as the reference's
// `checkMessages` judges them against the closed catalogue of its own tests
// (`packages/a2ui/test/support/catalog.ts`, read as a test-support module, ADR 0024 §7):
// - `a2ui/payloads.json`: the catalogue document, the valid payloads and the planted payloads,
//   one per rule, each with the errors `checkMessages` returns, in order (code, `surfaceId`,
//   path, message);
// - `a2ui/identifiers.json`: one surface per identifier case, the candidate the id of a child
//   (or the root's own `root`), with the reference's verdict and errors; one case is a code point
//   assigned in Unicode 17, whose verdict a port compares only where its own Unicode tables
//   assign it (D-48);
// - `a2ui/vectors.json`: the adapted official vectors of `conformance/a2ui/validator_v1_0.json`,
//   each with the reference's errors against the vector's own catalogue.
// `a2uiProblems` judges the files on disk again: each recorded error list must equal what
// `checkMessages` returns, and each vector's verdict the one the official suite expects.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type A2uiError, checkMessages, readCatalog } from '@lugos/a2ui'
import type { JsonValue } from '@lugos/core'
import {
  CATALOG_ID,
  catalogDocument,
  plantedPayloads,
  validPayloads,
} from '../../../typescript/packages/a2ui/test/support/catalog.ts'

const FIXTURES = 'conformance/fixtures/a2ui'
export const A2UI_PAYLOADS = `${FIXTURES}/payloads.json`
export const A2UI_IDENTIFIERS = `${FIXTURES}/identifiers.json`
export const A2UI_VECTORS = `${FIXTURES}/vectors.json`
/** The adapted official vectors, vendored with their source (Apache-2.0). */
export const A2UI_VENDORED = 'conformance/a2ui/validator_v1_0.json'
const REFERENCE = join(import.meta.dirname, '../../..')

const SOURCE = 'packages/a2ui/test/acceptance/messages.oracle.test.ts'

/** A JSON round trip: the errors as a port reads them from the file. */
const plain = (errors: readonly A2uiError[]): A2uiError[] => JSON.parse(JSON.stringify(errors))

/**
 * The identifier cases: accepted `root`, `_a` and `é1`; refused `1a`, `a-b` and the empty
 * string (FR-PRO6); and U+10940 SIDETIC LETTER N01, a letter (`Lo`, so `XID_Start`) assigned in
 * Unicode 17.0, which a runtime with older tables refuses.
 */
const IDENTIFIERS: readonly { readonly id: string; readonly unicode?: string }[] = [
  { id: 'root' },
  { id: '_a' },
  { id: 'é1' },
  { id: '1a' },
  { id: 'a-b' },
  { id: '' },
  { id: '\u{10940}', unicode: '17.0' },
]

/** A surface whose root holds one text child named `id`; for `root`, the root alone. */
function identifierSurface(id: string): JsonValue[] {
  const components: JsonValue[] =
    id === 'root'
      ? [{ id: 'root', component: 'Card', children: [] }]
      : [
          { id: 'root', component: 'Card', children: [id] },
          { id, component: 'Text', text: 'Hello' },
        ]
  return [
    { version: '1.0', createSurface: { surfaceId: 'ids', catalogId: CATALOG_ID, components } },
  ]
}

type Vendored = {
  readonly source: { readonly [key: string]: string }
  readonly cases: readonly {
    readonly name: string
    readonly step: number
    readonly catalog: JsonValue
    readonly messages: JsonValue
    readonly valid: boolean
    readonly expected?: { readonly code: string; readonly path?: string }
  }[]
}

async function readVendored(repository: string): Promise<Vendored> {
  return JSON.parse(await readFile(join(repository, A2UI_VENDORED), 'utf8'))
}

/** The verdict problems of one vector: the reference against what the suite expects. */
function vectorProblems(vector: Vendored['cases'][number], errors: readonly A2uiError[]) {
  const problems: string[] = []
  if ((errors.length === 0) !== vector.valid) {
    const verdict = errors.length === 0 ? 'accepts' : 'refuses'
    problems.push(`${vector.name}: the reference ${verdict} it, the suite does not`)
  }
  const { expected } = vector
  if (expected !== undefined && !errors.some((error) => error.code === expected.code)) {
    problems.push(`${vector.name}: no ${expected.code} error`)
  }
  if (expected?.path !== undefined && !errors.some((error) => error.path === expected.path)) {
    problems.push(`${vector.name}: no error at ${expected.path}`)
  }
  return problems
}

/** The A2UI fixture files, by path. Fails when the reference's verdict on a vector is not the suite's. */
export async function a2uiFixtures(repository: string, pin: string): Promise<Map<string, unknown>> {
  const document = catalogDocument()
  const catalog = readCatalog(document)
  const files = new Map<string, unknown>()
  files.set(A2UI_PAYLOADS, {
    pin,
    version: 1,
    source: SOURCE,
    catalog: document,
    valid: validPayloads().map(({ name, payload }) => ({
      name,
      payload,
      errors: plain(checkMessages(catalog, payload)),
    })),
    planted: plantedPayloads().map(({ rule, protocol, code, path, payload }) => ({
      rule,
      protocol,
      code,
      path,
      payload,
      errors: plain(checkMessages(catalog, payload)),
    })),
  })
  files.set(A2UI_IDENTIFIERS, {
    pin,
    version: 1,
    source: 'packages/a2ui/src/domain/json.ts',
    rule: '/^[\\p{XID_Start}_][\\p{XID_Continue}]*$/u',
    cases: IDENTIFIERS.map(({ id, unicode }) => {
      const payload = identifierSurface(id)
      const errors = plain(checkMessages(catalog, payload))
      return {
        id,
        ...(unicode !== undefined && { unicode, codePoint: `U+${hex(id)}` }),
        accepted: errors.length === 0,
        payload,
        errors,
      }
    }),
  })
  const vendored = await readVendored(repository)
  const cases = vendored.cases.map((vector) => {
    const errors = plain(checkMessages(readCatalog(vector.catalog), vector.messages))
    const problems = vectorProblems(vector, errors)
    if (problems.length > 0) throw new Error(`${A2UI_VENDORED}: ${problems.join('; ')}`)
    return { name: vector.name, step: vector.step, errors }
  })
  files.set(A2UI_VECTORS, {
    pin,
    version: 1,
    source: A2UI_VENDORED,
    vendored: vendored.source,
    cases,
  })
  return files
}

const hex = (text: string) => (text.codePointAt(0) ?? 0).toString(16).toUpperCase()

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type Judged = { readonly errors?: unknown; readonly payload?: JsonValue }

/** Each entry whose recorded errors are not what `checkMessages` returns, by `label`. */
function judge(
  path: string,
  catalog: ReturnType<typeof readCatalog>,
  entries: unknown,
  label: (entry: { readonly [key: string]: unknown }) => string,
): string[] {
  if (!Array.isArray(entries)) return [`${path}: no list of cases`]
  return entries.flatMap((entry: Judged & { readonly [key: string]: unknown }) =>
    same(entry.errors, plain(checkMessages(catalog, entry.payload)))
      ? []
      : [`${path}: ${label(entry)}: the recorded errors differ from checkMessages`],
  )
}

async function readJson(repository: string, path: string): Promise<unknown> {
  const text = await readFile(join(repository, path), 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * The problems of the A2UI files on disk: each recorded error list, judged again by
 * `checkMessages` against the recorded catalogue, and each adapted vector by the suite's
 * verdict. A missing file is left to the byte comparison.
 */
export async function a2uiProblems(repository: string): Promise<string[]> {
  const problems: string[] = []
  const payloads = (await readJson(repository, A2UI_PAYLOADS)) as {
    catalog?: unknown
    valid?: unknown
    planted?: unknown
  } | null
  if (payloads === null) problems.push(`${A2UI_PAYLOADS}: not JSON`)
  else if (payloads !== undefined) {
    const catalog = readCatalog(payloads.catalog)
    problems.push(...judge(A2UI_PAYLOADS, catalog, payloads.valid, (entry) => String(entry.name)))
    problems.push(...judge(A2UI_PAYLOADS, catalog, payloads.planted, (entry) => String(entry.rule)))
  }
  const identifiers = (await readJson(repository, A2UI_IDENTIFIERS)) as { cases?: unknown } | null
  if (identifiers === null) problems.push(`${A2UI_IDENTIFIERS}: not JSON`)
  else if (identifiers !== undefined) {
    const catalog = readCatalog(catalogDocument())
    const label = (entry: { readonly [key: string]: unknown }) => JSON.stringify(entry.id)
    problems.push(...judge(A2UI_IDENTIFIERS, catalog, identifiers.cases, label))
  }
  const vectors = (await readJson(repository, A2UI_VECTORS)) as { cases?: unknown } | null
  if (vectors === null) problems.push(`${A2UI_VECTORS}: not JSON`)
  else if (vectors !== undefined) {
    // The vendored vectors are an input of the reference, read from its own checkout: the tree
    // judged may hold the generated files alone.
    const vendored = await readVendored(REFERENCE)
    const recorded = Array.isArray(vectors.cases) ? vectors.cases : []
    for (const vector of vendored.cases) {
      const entry = recorded.find((each: { name?: unknown }) => each.name === vector.name)
      const errors = plain(checkMessages(readCatalog(vector.catalog), vector.messages))
      if (entry === undefined) problems.push(`${A2UI_VECTORS}: ${vector.name}: missing`)
      else if (!same(entry.errors, errors)) {
        problems.push(
          `${A2UI_VECTORS}: ${vector.name}: the recorded errors differ from checkMessages`,
        )
      }
      for (const problem of vectorProblems(vector, errors)) {
        problems.push(`${A2UI_VECTORS}: ${problem}`)
      }
    }
  }
  return problems
}
