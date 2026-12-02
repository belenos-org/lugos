// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal test: the Node coverage of src/domain/catalog.ts, which the usage tests reach only
// through dist/. The same refusals are documented by the usage test read-a-closed-catalogue.
import type { JsonValue } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { readCatalog } from '../../src/index.ts'

type Json = { [key: string]: JsonValue }

/** A one-component catalogue whose root `Panel` has the given extra properties. */
function panelCatalog(properties: Json, extra: Json = {}): Json {
  return {
    catalogId: 'urn:lugos:test:panel',
    components: {
      Panel: {
        type: 'object',
        properties: { component: { const: 'Panel' }, ...properties },
        required: ['component'],
      },
    },
    ...extra,
  }
}

const panelProperties: Json = { component: { const: 'Panel' } }

function placeOf(document: unknown): string | undefined {
  try {
    readCatalog(document)
  } catch (error) {
    if (!(error instanceof LugosConfigError)) throw error
    return /at `([^`]*)`/.exec(error.message)?.[1]
  }
  return undefined
}

describe('readCatalog', () => {
  it('names the place of each malformed document, component or keyword', () => {
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const cases: [unknown, string][] = [
      ['catalogue', ''],
      [{ catalogId: 'c', components: {}, deep: loop }, '/deep/self/self'],
      [{ catalogId: 'c', components: {}, functions: 'none' }, '/functions'],
      [{ catalogId: 'c', components: {}, $defs: [] }, '/$defs'],
      [{ catalogId: 'c' }, '/components'],
      [{ catalogId: 'c', components: { Panel: 3 } }, '/components/Panel'],
      [panelCatalog({ size: { type: 'text' } }), '/components/Panel/properties/size/type'],
      [panelCatalog({ size: { $ref: '#/$defs/Size' } }), '/components/Panel/properties/size/$ref'],
      [panelCatalog({ size: { items: 3 } }), '/components/Panel/properties/size/items'],
      [
        panelCatalog({ size: { oneOf: [{ minimum: 1 }] } }),
        '/components/Panel/properties/size/oneOf/0/minimum',
      ],
      [
        panelCatalog({}, { $defs: { Size: { additionalProperties: 'no' } } }),
        '/$defs/Size/additionalProperties',
      ],
      [
        {
          catalogId: 'c',
          components: { Panel: { properties: panelProperties, allowedParents: 'Surface' } },
        },
        '/components/Panel/allowedParents',
      ],
    ]
    for (const [document, place] of cases) {
      const found = placeOf(document)
      expect({ place: found?.startsWith(place) }).toEqual({ place: true })
    }
  })
})
