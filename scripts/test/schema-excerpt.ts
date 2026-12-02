// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A small checker for the vendored CycloneDX schema excerpt: only the keywords the excerpt uses
// ($ref to #/definitions, type, required, enum, properties, additionalProperties: false, items,
// pattern, minimum, minLength, maxItems, uniqueItems, oneOf). Returns one line per violation.

type Schema = { readonly [keyword: string]: unknown }

const isObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const typeOf = (value: unknown): string => {
  if (Array.isArray(value)) return 'array'
  if (value === null) return 'null'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

export function checkAgainst(root: Schema, value: unknown): string[] {
  const definitions = isObject(root.definitions) ? root.definitions : {}

  const visit = (schema: Schema, node: unknown, at: string): string[] => {
    if (typeof schema.$ref === 'string') {
      const target = definitions[schema.$ref.replace('#/definitions/', '')]
      if (!isObject(target)) return [`${at}: unknown $ref ${schema.$ref}`]
      return visit(target, node, at)
    }
    const errors: string[] = []
    if (typeof schema.type === 'string' && typeOf(node) !== schema.type) {
      return [`${at}: expected ${schema.type}, got ${typeOf(node)}`]
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(node)) {
      errors.push(`${at}: ${JSON.stringify(node)} is not one of ${JSON.stringify(schema.enum)}`)
    }
    if (typeof node === 'string') {
      if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(node)) {
        errors.push(`${at}: does not match ${schema.pattern}`)
      }
      if (typeof schema.minLength === 'number' && node.length < schema.minLength) {
        errors.push(`${at}: shorter than ${schema.minLength}`)
      }
    }
    if (typeof node === 'number' && typeof schema.minimum === 'number' && node < schema.minimum) {
      errors.push(`${at}: below ${schema.minimum}`)
    }
    if (Array.isArray(node)) {
      if (typeof schema.maxItems === 'number' && node.length > schema.maxItems) {
        errors.push(`${at}: more than ${schema.maxItems} item(s)`)
      }
      if (schema.uniqueItems === true) {
        const seen = new Set(node.map((item) => JSON.stringify(item)))
        if (seen.size !== node.length) errors.push(`${at}: items are not unique`)
      }
      if (isObject(schema.items)) {
        const items = schema.items
        node.forEach((item, index) => {
          errors.push(...visit(items, item, `${at}/${index}`))
        })
      }
    }
    if (isObject(node)) {
      for (const name of Array.isArray(schema.required) ? schema.required : []) {
        if (!(name in node)) errors.push(`${at}: missing required property ${name}`)
      }
      const properties = isObject(schema.properties) ? schema.properties : {}
      for (const [name, child] of Object.entries(node)) {
        const property = properties[name]
        if (isObject(property)) errors.push(...visit(property, child, `${at}/${name}`))
        else if (schema.additionalProperties === false) {
          errors.push(`${at}: property ${name} is not allowed`)
        }
      }
    }
    if (Array.isArray(schema.oneOf)) {
      const passing = schema.oneOf.filter(
        (option) => isObject(option) && visit(option, node, at).length === 0,
      )
      if (passing.length !== 1) {
        errors.push(
          `${at}: matches ${passing.length} of the oneOf alternatives, expected exactly 1`,
        )
      }
    }
    return errors
  }

  return visit(root, value, '#')
}
