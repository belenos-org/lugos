// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// readCatalog beyond FR-UI4: local $defs, keyword values and the shape of the document.
import type { JsonValue } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { checkMessages, readCatalog } from '../../src/index.ts'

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

const panel = (fields: Json): JsonValue[] => [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 's',
      catalogId: 'urn:lugos:test:panel',
      components: [{ id: 'root', component: 'Panel', ...fields }],
    },
  },
]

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
  it('resolves $refs into the document’s own $defs', () => {
    const catalog = readCatalog(
      panelCatalog(
        { tone: { $ref: '#/$defs/Tone' } },
        { $defs: { Tone: { enum: ['info', 'warn'] } }, functions: [] },
      ),
    )
    expect(checkMessages(catalog, panel({ tone: 'info' }))).toEqual([])
    expect(checkMessages(catalog, panel({ tone: 'loud' }))).toEqual([
      expect.objectContaining({ path: '/0/createSurface/components/0/tone' }),
    ])
  })

  it('keeps every component closed, even with additionalProperties true', () => {
    const catalog = readCatalog({
      catalogId: 'urn:lugos:test:panel',
      components: {
        Panel: { properties: { component: { const: 'Panel' } }, additionalProperties: true },
      },
    })
    expect(checkMessages(catalog, panel({ extra: 1 }))).toEqual([
      expect.objectContaining({ path: '/0/createSurface/components/0/extra' }),
    ])
  })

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
