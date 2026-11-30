// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The supported A2UI v1.0 common types and the implicit component properties, written in the
// schema subset the validator understands (ADR 0006, section 6). Anything else is refused.
import type { JsonObject } from './json.ts'

/** A reference to a common type, by its name in `common_types.json`. */
export const COMMON_REF = /^(?:[^#]*\/)?common_types\.json#\/\$defs\/([^/]+)$/
/** A reference into the catalogue's own `$defs`. */
export const LOCAL_REF = /^#\/\$defs\/([^/]+)$/

export const closed = (properties: JsonObject, ...required: string[]): JsonObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

const STRING = { type: 'string' }
const BOOLEAN = { type: 'boolean' }
const BINDING = closed({ '@path': STRING }, '@path')
const DYNAMIC_STRING = { oneOf: [STRING, BINDING] }
const CONTEXT = { additionalProperties: { oneOf: [STRING, { type: 'number' }, BOOLEAN, BINDING] } }
const EVENT = closed({ name: STRING, userMessage: DYNAMIC_STRING, context: CONTEXT }, 'name')

/** The supported common types. A value checked as a `ComponentId` references a child. */
export const COMMON_TYPES: { readonly [name: string]: JsonObject } = {
  ComponentId: STRING,
  ChildList: { type: 'array', items: { $ref: 'common_types.json#/$defs/ComponentId' } },
  DataBinding: BINDING,
  DynamicString: DYNAMIC_STRING,
  Action: closed({ event: EVENT }, 'event'),
}

/** What every component may hold besides its catalogue's properties (`ComponentCommon`). */
export const IMPLICIT_PROPERTIES: JsonObject = {
  id: STRING,
  '@accessibility': closed({
    label: DYNAMIC_STRING,
    description: DYNAMIC_STRING,
    live: { enum: ['off', 'polite', 'assertive'] },
    hidden: { oneOf: [BOOLEAN, BINDING] },
  }),
  '@metadata': closed({ extensions: { type: 'object' } }),
}

/** A tool output `{ a2ui_operations }`: messages of one `createSurface` and nothing else. */
export function envelope(catalogId: string): JsonObject {
  const surface = {
    surfaceId: STRING,
    catalogId: { const: catalogId },
    components: { type: 'array' },
  }
  const create = closed({ ...surface, dataModel: { type: 'object' } }, ...Object.keys(surface))
  const message = closed(
    { version: { const: '1.0' }, createSurface: create },
    'version',
    'createSurface',
  )
  return closed({ a2ui_operations: { type: 'array', items: message } }, 'a2ui_operations')
}
