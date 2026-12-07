// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OR2 (ADR 0011, section 5): every Open Responses cassette checked against the pinned excerpt
// of the 2026-04-24 OpenAPI file. The check reads a few JSON Schema keywords and needs no validator.
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createParser } from 'eventsource-parser'
import { describe, expect, it } from 'vitest'

type Schema = { readonly [keyword: string]: unknown }

const fixture = fileURLToPath(new URL('../fixtures/open-responses-2026-04-24', import.meta.url))
const cassettes = fileURLToPath(new URL('../cassettes', import.meta.url))

/** The keywords the check reads. */
const CHECKED = [
  'type',
  'required',
  'properties',
  'items',
  'enum',
  'const',
  '$ref',
  'allOf',
  'oneOf',
  'anyOf',
] as const
/** The keywords of the excerpt the check does not read: bounds, formats and documentation. */
const NOT_CHECKED = [
  'additionalProperties',
  'default',
  'description',
  'discriminator',
  'example',
  'format',
  'maxItems',
  'maxLength',
  'maxProperties',
  'maximum',
  'minItems',
  'minLength',
  'minimum',
  'pattern',
  'title',
  'x-enumDescriptions',
  'x-openresponses-added-in',
  'x-unionDisplay',
  'x-unionTitle',
] as const

/**
 * Cassettes whose wire data is malformed or outside the schema on purpose, with the only problems
 * the check must find in them: their other events are checked like any other. The raw reasoning
 * text sent back is the opt-in `reasoningText` extension (ADR 0012, amendment of 2 Dec).
 */
const MALFORMED: Readonly<Record<string, readonly string[]>> = {
  'responses-invalid-json/001-post-v1-responses.json': [
    'event 1 (response.output_text.delta): data is not JSON',
  ],
  'responses-reasoning-text/002-post-v1-responses.json': [
    'request: body.input[1].content: expected null, got array',
  ],
}

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const schemaOf = (value: unknown): Schema => (isObject(value) ? value : {})
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

async function loadExcerpt() {
  const excerpt: unknown = JSON.parse(await readFile(join(fixture, 'openapi-excerpt.json'), 'utf8'))
  const root = schemaOf(excerpt)
  const schemas = schemaOf(schemaOf(root.components).schemas)
  const post = schemaOf(schemaOf(schemaOf(root.paths)['/responses']).post)
  const body = schemaOf(
    schemaOf(schemaOf(schemaOf(post.requestBody).content)['application/json']).schema,
  )
  const stream = schemaOf(
    schemaOf(
      schemaOf(schemaOf(schemaOf(schemaOf(post.responses)['200']).content)['text/event-stream'])
        .schema,
    ),
  )
  const resolve = (ref: unknown): Schema => {
    const name = typeof ref === 'string' ? ref.replace('#/components/schemas/', '') : ''
    const schema = schemas[name]
    if (!isObject(schema)) throw new Error(`unresolved $ref ${String(ref)}`)
    return schema
  }
  /** Each standard event type, with its schema. */
  const events = new Map(
    listOf(stream.oneOf).map((entry) => {
      const schema = resolve(schemaOf(entry).$ref)
      const type = listOf(schemaOf(schemaOf(schema.properties).type).enum)[0]
      return [String(type), schema] as const
    }),
  )
  return { schemas, body: resolve(body.$ref), events, resolve }
}

type Excerpt = Awaited<ReturnType<typeof loadExcerpt>>

const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : Number.isInteger(value)
        ? 'integer'
        : typeof value

const hasType = (value: unknown, type: unknown): boolean => {
  const actual = typeOf(value)
  return type === actual || (type === 'number' && actual === 'integer')
}

/** The problems of `value` against `schema`, each naming the path of the field at fault. */
function validate(excerpt: Excerpt, value: unknown, schema: Schema, path: string): string[] {
  if (schema.$ref !== undefined) {
    return validate(excerpt, value, excerpt.resolve(schema.$ref), path)
  }
  const problems: string[] = []
  for (const nested of listOf(schema.allOf)) {
    problems.push(...validate(excerpt, value, schemaOf(nested), path))
  }
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    if (schema[keyword] === undefined) continue
    const branches = listOf(schema[keyword]).map((nested) =>
      validate(excerpt, value, schemaOf(nested), path),
    )
    const matched = branches.filter((found) => found.length === 0).length
    if (keyword === 'oneOf' && matched > 1) {
      problems.push(`${path}: matches ${matched} oneOf branches`)
    } else if (matched === 0) {
      // Report the closest branch: one whose type matched, then the one with fewest problems.
      const ranked = [...branches].sort(
        (a, b) =>
          Number(a.some((p) => p.startsWith(`${path}:`))) -
            Number(b.some((p) => p.startsWith(`${path}:`))) || a.length - b.length,
      )
      problems.push(...(ranked[0] ?? [`${path}: matches no ${keyword} branch`]))
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((type) => hasType(value, type))) {
      return [...problems, `${path}: expected ${types.join(' or ')}, got ${typeOf(value)}`]
    }
  }
  const allowed = listOf(schema.enum)
  if (schema.enum !== undefined && !allowed.includes(value)) {
    problems.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(allowed)}`)
  }
  if ('const' in schema && schema.const !== value) {
    problems.push(`${path}: ${JSON.stringify(value)} is not ${JSON.stringify(schema.const)}`)
  }
  if (isObject(value)) {
    for (const field of listOf(schema.required)) {
      if (typeof field === 'string' && !(field in value)) {
        problems.push(`${path}.${field}: required field missing`)
      }
    }
    for (const [field, nested] of Object.entries(schemaOf(schema.properties))) {
      if (field in value) {
        problems.push(...validate(excerpt, value[field], schemaOf(nested), `${path}.${field}`))
      }
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, index) => {
      problems.push(...validate(excerpt, item, schemaOf(schema.items), `${path}[${index}]`))
    })
  }
  return problems
}

/** Every Open Responses cassette, by path relative to `test/cassettes`. */
async function responseCassettes(): Promise<Map<string, unknown>> {
  const found = new Map<string, unknown>()
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (entry.name.endsWith('.json')) {
        found.set(relative(cassettes, path), JSON.parse(await readFile(path, 'utf8')))
      }
    }
  }
  for (const entry of await readdir(cassettes, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('responses-')) {
      await visit(join(cassettes, entry.name))
    }
  }
  return found
}

const SLUG_PREFIXED = /^[a-z0-9_-]+:[a-z0-9_.-]+$/

/** The server-sent events of a body: their `event` field and their `data` field. */
function sseOf(body: string): { readonly event: string | undefined; readonly data: string }[] {
  const events: { event: string | undefined; data: string }[] = []
  const parser = createParser({ onEvent: ({ event, data }) => events.push({ event, data }) })
  parser.feed(body)
  return events
}

/** The problems of one server-sent event, each naming the event and the field's path. */
function checkEvent(excerpt: Excerpt, index: number, event: string | undefined, data: string) {
  if (data.trim() === '[DONE]') return []
  const name = `event ${index} (${event ?? 'no event field'})`
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return [`${name}: data is not JSON`]
  }
  const problems: string[] = []
  const schema = event === undefined ? undefined : excerpt.events.get(event)
  if (schema === undefined && !SLUG_PREFIXED.test(event ?? '')) {
    problems.push(`${name}: not a standard or slug-prefixed event type`)
  }
  if (schemaOf(value).type !== event) problems.push(`${name}: data.type is not the event type`)
  if (schema !== undefined) {
    problems.push(...validate(excerpt, value, schema, 'data').map((p) => `${name}: ${p}`))
  }
  return problems
}

/** The problems of one cassette: its request body, then each event of its response. */
function checkCassette(excerpt: Excerpt, cassette: unknown): string[] {
  const { request, response } = schemaOf(cassette)
  const problems: string[] = []
  const body: unknown = JSON.parse(String(schemaOf(request).body))
  const declared = schemaOf(excerpt.body.properties)
  for (const field of Object.keys(schemaOf(body))) {
    if (!(field in declared)) problems.push(`request: body.${field} is not declared`)
  }
  problems.push(...validate(excerpt, body, excerpt.body, 'body').map((p) => `request: ${p}`))
  const { headers, body: text } = schemaOf(response)
  if (String(schemaOf(headers)['content-type']).startsWith('text/event-stream')) {
    sseOf(String(text)).forEach(({ event, data }, index) => {
      problems.push(...checkEvent(excerpt, index, event, data))
    })
  }
  return problems
}

/** The keywords used anywhere in a schema, its nested schemas included. */
function keywordsOf(schema: unknown, into = new Set<string>()): Set<string> {
  if (!isObject(schema)) return into
  for (const [keyword, value] of Object.entries(schema)) {
    into.add(keyword)
    if (keyword === 'properties')
      for (const nested of Object.values(schemaOf(value))) keywordsOf(nested, into)
    else if (keyword === 'items' || keyword === 'additionalProperties') keywordsOf(value, into)
    else if (keyword === 'allOf' || keyword === 'oneOf' || keyword === 'anyOf') {
      for (const nested of listOf(value)) keywordsOf(nested, into)
    }
  }
  return into
}

describe('Open Responses cassettes and the pinned schema', () => {
  it('FR-OR2: given the schema excerpt, vendored as the transitive $ref closure of CreateResponseBody and the 24 streaming event schemas, with its source URL, the commit dce9ddb, the excerpt rule and the Apache-2.0 licence text; every Open Responses cassette; two planted events written in the test, one missing a required field of its schema and one with a field of the wrong JSON type, when the fixture check reads them, then every request body holds only declared top-level fields matching their schemas, every SSE event is standard or slug-prefixed with data.type equal to it and holds the required fields of its schemas with their types, and the two planted events fail, each naming the event and the field path', async () => {
    const excerpt = await loadExcerpt()

    // The fixture: its source, its rule, its licence, and a closed excerpt.
    const source = await readFile(join(fixture, 'SOURCE.md'), 'utf8')
    expect(source).toContain('https://github.com/openresponses/openresponses')
    expect(source).toContain('dce9ddb')
    expect(source).toContain('Excerpt rule')
    expect(await readFile(join(fixture, 'LICENSE'), 'utf8')).toContain('Apache License')
    expect(excerpt.events.size).toBe(24)
    const refs = JSON.stringify(excerpt.schemas).match(/"#\/components\/schemas\/[^"]+"/g) ?? []
    for (const ref of refs) expect(() => excerpt.resolve(JSON.parse(ref))).not.toThrow()

    // Every keyword of the excerpt is either read or listed as not checked.
    const used = new Set<string>()
    for (const schema of Object.values(excerpt.schemas)) keywordsOf(schema, used)
    expect(
      [...used].filter(
        (k) =>
          !(CHECKED as readonly string[]).includes(k) &&
          !(NOT_CHECKED as readonly string[]).includes(k),
      ),
    ).toEqual([])

    // Every Open Responses cassette.
    const all = await responseCassettes()
    expect(all.size).toBeGreaterThan(0)
    const problems: Record<string, readonly string[]> = {}
    for (const [path, cassette] of all) {
      const found = checkCassette(excerpt, cassette)
      if (found.length > 0) problems[path] = found
    }
    expect(problems).toEqual(MALFORMED)

    // Two planted events.
    const missing = checkEvent(
      excerpt,
      0,
      'response.output_text.delta',
      JSON.stringify({
        type: 'response.output_text.delta',
        sequence_number: 3,
        item_id: 'msg_1',
        output_index: 0,
        content_index: 0,
      }),
    )
    expect(missing).toEqual([
      'event 0 (response.output_text.delta): data.delta: required field missing',
    ])
    const wrongType = checkEvent(
      excerpt,
      0,
      'response.output_item.done',
      JSON.stringify({
        type: 'response.output_item.done',
        sequence_number: 9,
        output_index: 1,
        item: {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'get_weather',
          arguments: { city: 'Paris' },
          status: 'completed',
        },
      }),
    )
    expect(wrongType).toEqual([
      'event 0 (response.output_item.done): data.item.arguments: expected string, got object',
    ])
  })
})
