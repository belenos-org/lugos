// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// MCP 2026-07-28 form elicitation (ADR 0007, section 4): the `ask` tool's input, a form schema
// with exactly MCP's primitive and enum schemas, and the answers a form accepts.
import type { Elicitation, JsonSchema, JsonValue } from '@lugos/core'

type JsonObject = { readonly [key: string]: JsonValue }
type Kind = 'string' | 'number' | 'integer' | 'boolean' | 'single' | 'multi'
type Property = { readonly kind: Kind; readonly schema: JsonObject; readonly allowed: string[] }
type Form = { readonly properties: Map<string, Property>; readonly required: readonly string[] }
export type Parsed<T> = { readonly value: T } | { readonly issues: readonly string[] }

const FORMATS: readonly JsonValue[] = ['email', 'uri', 'date', 'date-time']
const COMMON = ['type', 'title', 'description', 'default']

/** The `ask` tool's input: MCP's `ElicitRequestFormParams`, and no other key. */
export function parseAsk(input: unknown): Parsed<Elicitation> {
  if (!isJsonObject(input)) return { issues: ['the input must be an object'] }
  const issues = extraKeys('the input', input, ['mode', 'message', 'requestedSchema'])
  if (input.mode !== undefined && input.mode !== 'form') issues.push('mode must be "form"')
  const { message, requestedSchema } = input
  if (typeof message !== 'string') issues.push('message must be a string')
  const form = parseForm(requestedSchema)
  if ('issues' in form) issues.push(...form.issues)
  if (issues.length > 0 || typeof message !== 'string' || !isJsonObject(requestedSchema)) {
    return { issues }
  }
  return { value: { message, requestedSchema } }
}

/**
 * The issues of an answer's `content` against a form's `requestedSchema`; none when it fits.
 * `content` holds only the form's properties, every required one, each value of its schema's
 * type with no coercion. String lengths count code points; `format` is not checked.
 */
export function checkElicitation(schema: JsonSchema, content: unknown): readonly string[] {
  const form = parseForm(schema)
  if ('issues' in form) return form.issues
  if (!isJsonObject(content)) return ['content must be an object']
  const { properties, required } = form.value
  const issues = required.flatMap((key) =>
    Object.hasOwn(content, key) ? [] : [`${key} is required`],
  )
  for (const [key, value] of Object.entries(content)) {
    const property = properties.get(key)
    const issue = property ? valueIssue(key, property, value) : `${key} is not asked`
    if (issue !== undefined) issues.push(issue)
  }
  return issues
}

function parseForm(schema: unknown): Parsed<Form> {
  if (!isJsonObject(schema)) return { issues: ['requestedSchema must be an object'] }
  const issues = extraKeys('requestedSchema', schema, ['$schema', 'type', 'properties', 'required'])
  if (schema.type !== 'object') issues.push('requestedSchema.type must be "object"')
  if (!optional(schema.$schema, 'string')) issues.push('requestedSchema.$schema must be a string')
  const { properties: given, required = [] } = schema
  if (!isJsonObject(given)) return { issues: [...issues, 'requestedSchema.properties is missing'] }
  const properties = new Map<string, Property>()
  for (const [key, value] of Object.entries(given)) {
    const property = parseProperty(key, value)
    if ('issues' in property) issues.push(...property.issues)
    else properties.set(key, property.value)
  }
  if (!isStrings(required) || required.some((key) => !Object.hasOwn(given, key))) {
    issues.push('requestedSchema.required must name properties')
  }
  return issues.length > 0 || !isStrings(required)
    ? { issues }
    : { value: { properties, required } }
}

function parseProperty(key: string, schema: JsonValue): Parsed<Property> {
  if (!isJsonObject(schema)) return { issues: [`${key} must be a schema`] }
  const kind = kindOf(schema)
  if (kind === undefined) return { issues: [`${key} is not an MCP primitive or enum schema`] }
  const issues = extraKeys(key, schema, [...COMMON, ...keywords(kind, schema)])
  if (!optional(schema.title, 'string') || !optional(schema.description, 'string')) {
    issues.push(`${key}'s title and description must be strings`)
  }
  const counts = { string: ['minLength', 'maxLength'], multi: ['minItems', 'maxItems'] }
  for (const name of kind === 'string' || kind === 'multi' ? counts[kind] : []) {
    if (!optional(schema[name], 'count')) issues.push(`${key}.${name} must be a count`)
  }
  if (kind === 'string' && schema.format !== undefined && !FORMATS.includes(schema.format)) {
    issues.push(`${key}.format must be one of ${FORMATS.join(', ')}`)
  }
  if (kind === 'number' || kind === 'integer') {
    if (!optional(schema.minimum, 'number') || !optional(schema.maximum, 'number')) {
      issues.push(`${key}'s minimum and maximum must be numbers`)
    }
  }
  const allowed = kind === 'single' || kind === 'multi' ? choices(kind, schema) : []
  if (allowed === undefined) return { issues: [...issues, `${key} must list its choices`] }
  const property = { kind, schema, allowed }
  if (schema.default !== undefined) {
    const issue = valueIssue(`${key}.default`, property, schema.default)
    if (issue !== undefined) issues.push(issue)
  }
  return issues.length > 0 ? { issues } : { value: property }
}

function kindOf(schema: JsonObject): Kind | undefined {
  switch (schema.type) {
    case 'string':
      return 'enum' in schema || 'oneOf' in schema ? 'single' : 'string'
    case 'array':
      return 'multi'
    case 'number':
    case 'integer':
    case 'boolean':
      return schema.type
    default:
      return undefined
  }
}

function keywords(kind: Kind, schema: JsonObject): readonly string[] {
  switch (kind) {
    case 'string':
      return ['minLength', 'maxLength', 'format']
    case 'number':
    case 'integer':
      return ['minimum', 'maximum']
    case 'single':
      return 'enum' in schema ? ['enum', 'enumNames'] : ['oneOf']
    case 'multi':
      return ['minItems', 'maxItems', 'items']
    default:
      return []
  }
}

/** The values a select allows, or undefined when its choices are malformed. */
function choices(kind: 'single' | 'multi', schema: JsonObject): string[] | undefined {
  if (kind === 'single') {
    const { enum: values, enumNames: names, oneOf } = schema
    if (values === undefined) return titled(oneOf)
    if (!isStrings(values) || values.length === 0) return undefined
    const named = names === undefined || (isStrings(names) && names.length === values.length)
    return named ? [...values] : undefined
  }
  const { items } = schema
  if (!isJsonObject(items)) return undefined
  if ('anyOf' in items) return Object.keys(items).length === 1 ? titled(items.anyOf) : undefined
  const { type, enum: values } = items
  const exact = Object.keys(items).length === 2 && type === 'string'
  return exact && isStrings(values) && values.length > 0 ? [...values] : undefined
}

/** The `const` values of titled options `{ const, title }`, or undefined when malformed. */
function titled(options: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(options) || options.length === 0) return undefined
  const values = options.map((option) =>
    isJsonObject(option) &&
    Object.keys(option).length === 2 &&
    typeof option.const === 'string' &&
    typeof option.title === 'string'
      ? option.const
      : undefined,
  )
  return isStrings(values) ? [...values] : undefined
}

function valueIssue(key: string, { kind, schema, allowed }: Property, value: unknown) {
  switch (kind) {
    case 'string':
      return typeof value === 'string' &&
        within([...value].length, schema.minLength, schema.maxLength)
        ? undefined
        : `${key} must be a string within the length bounds`
    case 'number':
    case 'integer':
      return typeof value === 'number' &&
        Number.isFinite(value) &&
        (kind === 'number' || Number.isInteger(value)) &&
        within(value, schema.minimum, schema.maximum)
        ? undefined
        : `${key} must be ${kind === 'integer' ? 'an integer' : 'a number'} within the bounds`
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `${key} must be a boolean`
    case 'single':
      return typeof value === 'string' && allowed.includes(value)
        ? undefined
        : `${key} must be one of the choices`
    default:
      return Array.isArray(value) &&
        value.every((item) => typeof item === 'string' && allowed.includes(item)) &&
        new Set(value).size === value.length &&
        within(value.length, schema.minItems, schema.maxItems)
        ? undefined
        : `${key} must list distinct choices within the item bounds`
  }
}

function within(size: number, min: JsonValue | undefined, max: JsonValue | undefined): boolean {
  return (typeof min !== 'number' || size >= min) && (typeof max !== 'number' || size <= max)
}

function optional(value: JsonValue | undefined, type: 'string' | 'number' | 'count'): boolean {
  if (value === undefined) return true
  if (type === 'string') return typeof value === 'string'
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  return type === 'number' || (Number.isInteger(value) && value >= 0)
}

/** JSON data, as `JSON.parse` returns it. */
function isJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  return Array.isArray(value) ? value.every(isJson) : isJsonObject(value)
}

function isJsonObject(value: unknown): value is JsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(isJson)
  )
}

function isStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function extraKeys(where: string, value: JsonObject, allowed: readonly string[]): string[] {
  return Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${where} has an unknown key ${key}`)
}
