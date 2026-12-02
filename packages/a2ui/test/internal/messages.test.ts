// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal test: the Node coverage of src/domain/messages.ts and json.ts, which the usage tests
// reach only through dist/. The same rules are documented by the usage tests
// check-a-surface-before-rendering, describe-properties-with-the-schema-subset and
// let-the-model-repair-an-invalid-interface.
import type { JsonValue } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkMessages, readCatalog } from '../../src/index.ts'
import { catalogDocument, surface, validComponents } from '../support/catalog.ts'

const catalog = readCatalog(catalogDocument())
const at = (index: number, rest = ''): string => `/0/createSurface/components/${index}${rest}`

/** A one-component catalogue: `Panel`, under `parent`, with `slot` checked against `schema`. */
function slotted(schema: JsonValue, defs: { [name: string]: JsonValue } = {}, parent = 'Surface') {
  return readCatalog({
    catalogId: 'urn:lugos:test:panel',
    $defs: defs,
    components: {
      Panel: {
        type: 'object',
        allowedParents: [parent],
        properties: { component: { const: 'Panel' }, slot: schema },
      },
    },
  })
}

const panel = (slot: JsonValue): JsonValue[] => [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 's',
      catalogId: 'urn:lugos:test:panel',
      components: [{ id: 'root', component: 'Panel', slot }],
    },
  },
]

const paths = (errors: readonly { path: string }[]): string[] => errors.map((error) => error.path)

describe('checkMessages', () => {
  it('refuses envelopes that are not exactly one createSurface message', () => {
    const [message] = surface(validComponents())
    expect(paths(checkMessages(catalog, [message, message]))).toEqual([''])
    expect(paths(checkMessages(catalog, ['createSurface']))).toEqual(['/0'])
    expect(paths(checkMessages(catalog, [{ version: '1.0' }]))).toEqual(['/0/createSurface'])
    expect(
      paths(checkMessages(catalog, [{ version: '1.0', createSurface: { surfaceId: 's' } }])),
    ).toEqual(['/0/createSurface/catalogId', '/0/createSurface/components'])
  })

  it('reports odd components, extension keys and a root that refuses the surface', () => {
    const components: JsonValue[] = [
      ...validComponents(),
      'text',
      { component: 'Text', text: 'No id.' },
      { id: 'ghost', component: 'Ghost' },
    ]
    const root = components[0]
    if (typeof root === 'object' && root !== null && !Array.isArray(root)) {
      components[0] = { ...root, '@metadata': { extensions: { 'trace-id': 'x' } } }
    }
    const errors = checkMessages(catalog, surface(components))
    expect(paths(errors)).toEqual([
      at(0, '/@metadata/extensions/trace-id'),
      at(8),
      at(9, '/id'),
      at(10, '/component'),
      at(10),
    ])
    expect(errors.every((error) => error.surfaceId === 'answer')).toBe(true)
    const nested = checkMessages(slotted({ type: 'null' }, {}, 'Panel'), panel(null))
    expect(nested).toEqual([expect.objectContaining({ code: 'UNALLOWED_PARENT', path: at(0) })])
  })

  it('compares constants and enums by value, and needs exactly one matching form', () => {
    const constant = slotted({ const: { a: 1, b: [2] } })
    expect(checkMessages(constant, panel({ b: [2], a: 1 }))).toEqual(
      checkMessages(constant, panel({ a: 1, b: [2] })),
    )
    expect(paths(checkMessages(constant, panel({ a: 2, b: [2] })))).toContain(at(0, '/slot'))
    const twice = slotted({ oneOf: [{ type: 'string' }, { type: 'string' }] })
    expect(checkMessages(twice, panel('x'))[0]?.message).toContain('2 of the allowed forms')
  })

  it('never throws on a value that cannot be read, or on a schema that never ends', () => {
    const hostile = {}
    Object.defineProperty(hostile, 'version', {
      enumerable: true,
      get: () => {
        throw new Error('no')
      },
    })
    expect(checkMessages(catalog, [hostile])).toEqual([
      { code: 'VALIDATION_FAILED', path: '', message: 'the value cannot be read' },
    ])
    const alias = slotted({ $ref: '#/$defs/Loop' }, { Loop: { $ref: '#/$defs/Loop' } })
    expect(paths(checkMessages(alias, panel('x')))).toContain(at(0, '/slot'))
    const branching = { oneOf: [{ $ref: '#/$defs/Fork' }, { $ref: '#/$defs/Fork' }] }
    const fork = slotted({ $ref: '#/$defs/Fork' }, { Fork: branching })
    expect(paths(checkMessages(fork, panel('x')))).toContain(at(0, '/slot'))
  })
})
