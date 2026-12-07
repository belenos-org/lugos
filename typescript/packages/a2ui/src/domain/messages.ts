// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// checkMessages (ADR 0006, section 6): one complete createSurface, checked against the closed
// catalogue. Every problem is a value; nothing here throws, whatever the payload.
import type { Catalog } from './catalog.ts'
import { COMMON_REF, COMMON_TYPES, envelope, LOCAL_REF } from './common-types.ts'
import { IDENTIFIER, isRecord, notJsonAt, own, pointer, same } from './json.ts'

/** The A2UI error codes. */
export type A2uiErrorCode = 'VALIDATION_FAILED' | 'UNALLOWED_PARENT' | 'UNALLOWED_CHILD'

/** One problem of a payload; `path` is a JSON Pointer into the checked value. */
export type A2uiError = {
  readonly code: A2uiErrorCode
  readonly surfaceId?: string
  readonly path: string
  readonly message: string
}

type Problem = { readonly path: string; readonly message: string }
type ChildRef = { readonly id: string; readonly path: string }
type Node = { id: string; type: string; path: string; kids: readonly ChildRef[] }

/** Bounds on the schema work of one check, so that no catalogue or payload can exhaust it. */
const MAX_SCHEMA_DEPTH = 256
const MAX_STEPS = 1_000_000

function hasType(value: unknown, type: unknown): boolean {
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  return type === 'object' ? isRecord(value) : typeof value === type
}

function checker(catalog: Catalog) {
  const errors: A2uiError[] = []
  let surfaceId: string | undefined
  let steps = MAX_STEPS
  /** The children that the value being checked references, as `ComponentId`s. */
  let kids: ChildRef[] = []
  const report = (path: string, message: string, code: A2uiErrorCode = 'VALIDATION_FAILED') => {
    errors.push({ code, ...(surfaceId === undefined ? {} : { surfaceId }), path, message })
  }
  const rulesOf = (type?: string) => own(catalog.components, type)
  const resolve = (ref: string) =>
    own(COMMON_TYPES, COMMON_REF.exec(ref)?.[1]) ?? own(catalog.defs, LOCAL_REF.exec(ref)?.[1])

  /** A `oneOf` holds when exactly one branch does; only that branch's children count. */
  function oneOf(branches: readonly unknown[], value: unknown, path: string, depth: number) {
    const outer = kids
    const matched = branches.flatMap((branch) => {
      kids = []
      return checkValue(branch, value, path, depth + 1).length === 0 ? [kids] : []
    })
    kids = [...outer, ...(matched.length === 1 ? matched.flat() : [])]
    const call = isRecord(value) && '@call' in value ? ', and no function may be called' : ''
    const message = `${matched.length} of the allowed forms match, not 1${call}`
    return matched.length === 1 ? [] : [{ path, message }]
  }

  function checkValue(schema: unknown, value: unknown, path: string, depth = 0): Problem[] {
    steps -= 1
    const fail = (message: string): Problem[] => [{ path, message }]
    if (steps < 0 || depth > MAX_SCHEMA_DEPTH || !isRecord(schema)) return fail('cannot be checked')
    if (typeof schema.$ref === 'string') {
      const problems = checkValue(resolve(schema.$ref), value, path, depth + 1)
      if (problems.length > 0) return problems
      const isChild = COMMON_REF.exec(schema.$ref)?.[1] === 'ComponentId'
      if (isChild && typeof value === 'string') kids.push({ id: value, path })
    }
    if ('type' in schema && !hasType(value, schema.type))
      return fail(`expected ${String(schema.type)}`)
    if ('const' in schema && !same(value, schema.const)) {
      return fail(`expected ${JSON.stringify(schema.const)}`)
    }
    const { enum: allowed, oneOf: forms, items } = schema
    if (Array.isArray(allowed) && !allowed.some((item) => same(value, item))) {
      return fail(`expected one of ${JSON.stringify(allowed)}`)
    }
    const alternatives = Array.isArray(forms) ? oneOf(forms, value, path, depth) : []
    if (alternatives.length > 0) return alternatives
    if (Array.isArray(value) && items !== undefined) {
      return value.flatMap((item, i) => checkValue(items, item, pointer(path, i), depth + 1))
    }
    if (!isRecord(value)) return []
    const properties = isRecord(schema.properties) ? schema.properties : {}
    const problems = Object.entries(value).flatMap(([key, item]) => {
      const rule = Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties
      if (rule === false) return [{ path: pointer(path, key), message: `unknown property ${key}` }]
      return rule === undefined || rule === true ? [] : checkValue(rule, item, pointer(path, key))
    })
    const required = Array.isArray(schema.required) ? schema.required.map(String) : []
    for (const key of required.filter((name) => !Object.hasOwn(value, name))) {
      problems.push({ path: pointer(path, key), message: `${key} is missing` })
    }
    return problems
  }

  /** Checks one component against its catalogue entry; returns its node when it has an id. */
  function component(item: unknown, path: string): Node | undefined {
    kids = []
    if (!isRecord(item)) return void report(path, 'a component must be an object')
    const { id, component: type } = item
    const rules = typeof type === 'string' ? rulesOf(type) : undefined
    if (rules === undefined) report(`${path}/component`, `unknown component ${String(type)}`)
    for (const problem of rules === undefined ? [] : checkValue(rules.schema, item, path)) {
      report(problem.path, problem.message)
    }
    const extensions = isRecord(item['@metadata']) ? item['@metadata'].extensions : undefined
    for (const key of Object.keys(isRecord(extensions) ? extensions : {})) {
      if (!IDENTIFIER.test(key)) report(pointer(`${path}/@metadata/extensions`, key), 'not an id')
    }
    if (typeof id !== 'string') return undefined
    if (!IDENTIFIER.test(id)) report(`${path}/id`, `the id ${id} is not an identifier`)
    return { id, type: rules === undefined ? '' : String(type), path, kids }
  }

  /** Integrity: one root, resolved references, nesting rules, no cycle, all reachable. */
  function tree(nodes: ReadonlyMap<string, Node>, path: string) {
    const root = nodes.get('root')
    if (root === undefined) return report(path, 'no component has the id root')
    const placed = (child: Node, parent: string) => {
      const parents = rulesOf(child.type)?.allowedParents ?? []
      if (parents.length > 0 && parent !== '' && !parents.includes(parent)) {
        report(child.path, `${child.type} cannot be placed under ${parent}`, 'UNALLOWED_PARENT')
      }
    }
    placed(root, 'Surface')
    for (const parent of nodes.values()) {
      const allowed = rulesOf(parent.type)?.allowedChildren ?? []
      for (const ref of parent.kids) {
        const child = nodes.get(ref.id)
        if (child === undefined) report(ref.path, `no component has the id ${ref.id}`)
        else placed(child, parent.type)
        if (child?.type && allowed.length > 0 && !allowed.includes(child.type)) {
          report(ref.path, `${parent.type} cannot contain ${child.type}`, 'UNALLOWED_CHILD')
        }
      }
    }
    const open = new Map<string, boolean>()
    const visit = (node: Node): void => {
      open.set(node.id, true)
      for (const ref of node.kids) {
        const child = nodes.get(ref.id)
        if (open.get(ref.id)) report(ref.path, `a cycle: ${ref.id} contains itself`)
        else if (child !== undefined && !open.has(ref.id)) visit(child)
      }
      open.set(node.id, false)
    }
    visit(root)
    for (const node of nodes.values()) {
      if (!open.has(node.id)) report(node.path, `${node.id} is not reachable from root`)
    }
  }

  /** The envelope, then each component, then the integrity of the tree. */
  function payload(value: unknown) {
    const place = notJsonAt(value)
    if (place !== undefined) return report(place, 'not JSON data nested at most 64 deep')
    const operations = isRecord(value) ? value.a2ui_operations : undefined
    const message: unknown = Array.isArray(operations) ? operations[0] : undefined
    const create = isRecord(message) ? message.createSurface : undefined
    if (isRecord(create) && typeof create.surfaceId === 'string') surfaceId = create.surfaceId
    for (const problem of checkValue(envelope(catalog.catalogId), value, '')) {
      report(problem.path, problem.message)
    }
    if (Array.isArray(operations) && operations.length !== 1) {
      report('/a2ui_operations', 'expected exactly one message, with one complete createSurface')
    }
    const components = isRecord(create) ? create.components : undefined
    const path = '/a2ui_operations/0/createSurface/components'
    if (!Array.isArray(components)) return
    const nodes = new Map<string, Node>()
    components.forEach((item, index) => {
      const node = component(item, pointer(path, index))
      if (node !== undefined && nodes.has(node.id)) report(`${node.path}/id`, 'not unique')
      else if (node !== undefined) nodes.set(node.id, node)
    })
    tree(nodes, path)
  }

  return { errors, report, payload }
}

/**
 * The errors of a tool output `{ a2ui_operations }` against the catalogue, with paths from the
 * output. Never throws: a value that is not JSON, or cannot be read, is an error.
 */
export function checkPayload(catalog: Catalog, value: unknown): A2uiError[] {
  const check = checker(catalog)
  try {
    check.payload(value)
  } catch {
    check.report('', 'the value cannot be read')
  }
  return check.errors
}

/**
 * The errors of an `a2ui_operations` list against the catalogue, empty when it is valid: it
 * holds exactly one `version: "1.0"` message with one complete `createSurface` whose
 * `catalogId` is the catalogue's. Never throws, whatever the value.
 */
export function checkMessages(catalog: Catalog, payload: unknown): A2uiError[] {
  const prefix = '/a2ui_operations'
  return checkPayload(catalog, { a2ui_operations: payload }).map((error) => {
    return { ...error, path: error.path.slice(prefix.length) }
  })
}
