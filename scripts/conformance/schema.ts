// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A JSON Schema checker for the keywords the suite's own schemas use (`conformance/schema/`):
// `$ref` to `#/$defs/…`, `oneOf`, `type`, `const`, `enum`, `required`, `properties`,
// `additionalProperties`, `items`, `minItems`, `minimum`, `minLength` and `pattern`. Any other
// keyword fails, so a schema never holds a rule nobody checks. No dependency (ADR 0018, §11).

type Schema = { readonly [keyword: string]: unknown }

const KNOWN = new Set([
  '$schema',
  '$id',
  '$defs',
  '$ref',
  'title',
  'description',
  'oneOf',
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'minItems',
  'minimum',
  'minLength',
  'pattern',
])

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

const fits = (type: string, value: unknown) =>
  type === typeOf(value) || (type === 'number' && typeOf(value) === 'integer')

/** The problems of `value` against `root`, each naming its JSON pointer; empty when it is valid. */
export function checkSchema(root: Schema, value: unknown): string[] {
  const problems: string[] = []
  const check = (schema: Schema, item: unknown, at: string): void => {
    for (const keyword of Object.keys(schema)) {
      if (!KNOWN.has(keyword)) throw new Error(`schema: unsupported keyword ${keyword} at ${at}`)
    }
    const ref = schema.$ref
    if (typeof ref === 'string') {
      const name = ref.replace(/^#\/\$defs\//, '')
      const defs = isObject(root.$defs) ? root.$defs : {}
      const target = defs[name]
      if (!isObject(target)) throw new Error(`schema: unknown reference ${ref}`)
      check(target, item, at)
    }
    if (Array.isArray(schema.oneOf)) {
      const passing = schema.oneOf.filter((branch) => {
        if (!isObject(branch)) throw new Error(`schema: a oneOf branch at ${at} is not a schema`)
        return checkSchema({ $defs: root.$defs, ...branch }, item).length === 0
      })
      if (passing.length !== 1) {
        problems.push(`${at || '/'}: matches ${passing.length} of the oneOf branches, not 1`)
      }
    }
    if (typeof schema.type === 'string' && !fits(schema.type, item)) {
      problems.push(`${at || '/'}: is ${typeOf(item)}, not ${schema.type}`)
      return
    }
    if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(item)) {
      problems.push(`${at || '/'}: is not ${JSON.stringify(schema.const)}`)
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(item)) {
      problems.push(`${at || '/'}: ${JSON.stringify(item)} is not one of ${schema.enum.join(', ')}`)
    }
    if (typeof item === 'string') {
      if (typeof schema.minLength === 'number' && item.length < schema.minLength) {
        problems.push(`${at || '/'}: is shorter than ${schema.minLength}`)
      }
      if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(item)) {
        problems.push(`${at || '/'}: does not match ${schema.pattern}`)
      }
    }
    if (typeof item === 'number' && typeof schema.minimum === 'number' && item < schema.minimum) {
      problems.push(`${at || '/'}: is below ${schema.minimum}`)
    }
    if (Array.isArray(item)) {
      if (typeof schema.minItems === 'number' && item.length < schema.minItems) {
        problems.push(`${at || '/'}: has fewer than ${schema.minItems} items`)
      }
      if (isObject(schema.items)) {
        const items = schema.items
        item.forEach((element, index) => {
          check(items, element, `${at}/${index}`)
        })
      }
    }
    if (isObject(item)) {
      const properties = isObject(schema.properties) ? schema.properties : {}
      if (Array.isArray(schema.required)) {
        for (const key of schema.required) {
          if (typeof key === 'string' && !(key in item)) {
            problems.push(`${at || '/'}: misses the required property ${key}`)
          }
        }
      }
      for (const [key, element] of Object.entries(item)) {
        const property = properties[key]
        if (isObject(property)) check(property, element, `${at}/${key}`)
        else if (schema.additionalProperties === false) {
          problems.push(`${at || '/'}: has the property ${key}, which the schema does not allow`)
        } else if (isObject(schema.additionalProperties)) {
          check(schema.additionalProperties, element, `${at}/${key}`)
        }
      }
    }
  }
  check(root, value, '')
  return problems
}
