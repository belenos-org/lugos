// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// readCatalog (ADR 0006, section 6): the application's closed catalogue, read once and never
// fetched. Anything outside the M3 scope is a configuration error that names its place.
import type { JsonSchema } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { COMMON_REF, COMMON_TYPES, IMPLICIT_PROPERTIES, LOCAL_REF } from './common-types.ts'
import { isJsonObject, isRecord, notJsonAt, pointer } from './json.ts'

/** One component: its closed schema, implicit properties included, and its nesting rules. */
export type CatalogComponent = {
  readonly schema: JsonSchema
  /** Empty when the catalogue sets no rule, as in A2UI. */
  readonly allowedParents: readonly string[]
  readonly allowedChildren: readonly string[]
}

/** A closed catalogue, as `readCatalog` returns it. */
export type Catalog = {
  readonly catalogId: string
  readonly components: { readonly [name: string]: CatalogComponent }
  readonly defs: { readonly [name: string]: JsonSchema }
}

type Fields = { readonly [key: string]: unknown }

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const isText = (value: unknown): boolean => typeof value === 'string'

function fail(place: string, problem: string): never {
  throw new LugosConfigError(`A2UI catalogue, at \`${place}\`: ${problem}`)
}

const isNameList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(isText)
/** What each keyword's value must be. */
const VALUES: { readonly [keyword: string]: (value: unknown) => boolean } = {
  type: (value) => TYPES.has(String(value)),
  enum: Array.isArray,
  required: isNameList,
  oneOf: Array.isArray,
  properties: isRecord,
  description: isText,
  title: isText,
  $ref: isText,
}
const KEYWORDS = new Set([...Object.keys(VALUES), 'const', 'additionalProperties', 'items'])

function checkRef(ref: string, place: string, defs: Fields): void {
  const common = COMMON_REF.exec(ref)?.[1]
  const local = LOCAL_REF.exec(ref)?.[1] ?? ''
  if (common === undefined ? !Object.hasOwn(defs, local) : !Object.hasOwn(COMMON_TYPES, common)) {
    fail(place, `${ref} is neither a supported common type nor in this document's $defs`)
  }
}

/** Checks a schema against the supported subset of keywords, and returns it. */
function checkSchema(schema: unknown, place: string, defs: Fields): JsonSchema {
  if (!isJsonObject(schema)) fail(place, 'a schema must be an object')
  for (const [keyword, value] of Object.entries(schema)) {
    const at = pointer(place, keyword)
    if (!KEYWORDS.has(keyword)) fail(at, `the keyword ${keyword} is not supported`)
    if (VALUES[keyword]?.(value) === false) fail(at, `${keyword} has an invalid value`)
    if (keyword === '$ref') checkRef(String(value), at, defs)
    if (keyword === 'items' || (keyword === 'additionalProperties' && typeof value !== 'boolean')) {
      checkSchema(value, at, defs)
    }
    if (keyword === 'oneOf' || keyword === 'properties') {
      for (const [key, item] of Object.entries(value ?? {}))
        checkSchema(item, pointer(at, key), defs)
    }
  }
  return schema
}

function readNames(value: unknown, place: string, known: (name: string) => boolean) {
  if (value !== undefined && !isNameList(value)) fail(place, 'expected a list of component names')
  for (const [index, name] of (value ?? []).entries()) {
    if (!known(name)) fail(pointer(place, index), `${name} is not a component of the catalogue`)
  }
  return value ?? []
}

function readComponent(name: string, value: unknown, all: Fields, defs: Fields): CatalogComponent {
  const place = pointer('/components', name)
  if (name === 'Surface') fail(place, 'the name Surface is reserved')
  if (!isJsonObject(value)) fail(place, 'a component must be a schema object')
  const { allowedParents, allowedChildren, ...schema } = value
  const { properties = {}, required = [] } = checkSchema(schema, place, defs)
  const constant = isRecord(properties) ? properties.component : undefined
  if (!isRecord(properties) || !isRecord(constant) || constant.const !== name) {
    fail(place, `the component has no \`component\` constant "${name}"`)
  }
  const isComponent = (other: string): boolean => Object.hasOwn(all, other)
  return {
    schema: {
      ...schema,
      properties: { ...properties, ...IMPLICIT_PROPERTIES },
      required: [...(isNameList(required) ? required : []), 'id'],
      additionalProperties: false,
    },
    allowedParents: readNames(allowedParents, pointer(place, 'allowedParents'), (other) => {
      return other === 'Surface' || isComponent(other)
    }),
    allowedChildren: readNames(allowedChildren, pointer(place, 'allowedChildren'), isComponent),
  }
}

/**
 * Reads the application's closed catalogue, a JSON value it imports. Throws `LugosConfigError`,
 * naming the place, for a catalogue outside the M3 scope: no string `catalogId`, a component
 * without its `component` constant or named `Surface`, a `$ref` outside the document other
 * than to a supported common type, a keyword outside the supported subset, a non-empty
 * `functions`, or `allowedParents` or `allowedChildren` naming an unknown component.
 */
export function readCatalog(document: unknown): Catalog {
  if (!isJsonObject(document)) {
    fail(notJsonAt(document) ?? '', 'a catalogue is a JSON object nested at most 64 deep')
  }
  const { catalogId, components, functions = {}, $defs = {} } = document
  if (typeof catalogId !== 'string') fail('/catalogId', 'catalogId is missing or not a string')
  if (!isRecord(functions) && !Array.isArray(functions)) fail('/functions', 'not a list or map')
  if (Object.keys(functions).length > 0) fail('/functions', 'the catalogue declares a function')
  if (!isRecord($defs)) fail('/$defs', '$defs must be an object')
  if (!isRecord(components)) fail('/components', 'components must be an object')
  const defs = Object.entries($defs).map(([name, schema]) => {
    return [name, checkSchema(schema, pointer('/$defs', name), $defs)] as const
  })
  const read = Object.entries(components).map(([name, schema]) => {
    return [name, readComponent(name, schema, components, $defs)] as const
  })
  return { catalogId, components: Object.fromEntries(read), defs: Object.fromEntries(defs) }
}
