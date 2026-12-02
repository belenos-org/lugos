// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: read the application's closed catalogue at start-up, and learn why one is refused.
// The guide shows a catalogue in use and one refused keyword (minLength):
// https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#failure-cases
import { type Catalog, type CatalogComponent, checkMessages, readCatalog } from '@lugos/a2ui'
import { type JsonValue, LugosConfigError } from '@lugos/core'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('read a closed catalogue', () => {
  it('given the catalogue JSON an application ships, with a shared shape in its own $defs, when readCatalog reads it, then checkMessages accepts a surface built from its components and refuses any property the catalogue does not declare, even under additionalProperties true', () => {
    const catalog = readCatalog({
      catalogId: 'example.com:hours',
      $defs: { Tone: { enum: ['info', 'warn'] } },
      components: {
        Card: {
          allowedParents: ['Surface'],
          allowedChildren: ['Note'],
          properties: {
            component: { const: 'Card' },
            tone: { $ref: '#/$defs/Tone' },
            children: { $ref: 'common_types.json#/$defs/ChildList' },
          },
          required: ['component', 'children'],
          // Components stay closed whatever this says.
          additionalProperties: true,
        },
        Note: {
          properties: {
            component: { const: 'Note' },
            text: { $ref: 'common_types.json#/$defs/DynamicString' },
          },
          required: ['component', 'text'],
        },
      },
    })

    expectTypeOf(catalog).toEqualTypeOf<Catalog>()
    expectTypeOf<Catalog['components'][string]>().toEqualTypeOf<CatalogComponent>()
    expect(catalog.catalogId).toBe('example.com:hours')
    expect(Object.keys(catalog.components)).toEqual(['Card', 'Note'])
    expect(catalog.components.Card?.allowedChildren).toEqual(['Note'])
    // No rule in the catalogue: an empty list, so a Note may sit anywhere.
    expect(catalog.components.Note?.allowedParents).toEqual([])

    const surface = (card: { [key: string]: JsonValue }): JsonValue[] => [
      {
        version: '1.0',
        // dataModel is optional: this surface has none.
        createSurface: {
          surfaceId: 'hours',
          catalogId: 'example.com:hours',
          components: [
            { id: 'root', component: 'Card', children: ['note'], ...card },
            { id: 'note', component: 'Note', text: 'Open from 8:00.' },
          ],
        },
      },
    ]
    expect(checkMessages(catalog, surface({ tone: 'info' }))).toEqual([])
    expect(checkMessages(catalog, surface({ tone: 'loud' }))).toEqual([
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        surfaceId: 'hours',
        path: '/0/createSurface/components/0/tone',
      }),
    ])
    expect(checkMessages(catalog, surface({ color: 'red' }))).toEqual([
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        path: '/0/createSurface/components/0/color',
      }),
    ])
  })

  it('FR-UI4: given catalogues without catalogId, with a component lacking its component constant, named Surface, with a $ref to another document or to an unsupported common type, with patternProperties, with non-empty functions, or with allowedChildren or allowedParents naming an unknown component, when readCatalog reads each under a scoped denyNetwork, then each throws LugosConfigError naming the place and no network attempt is recorded', () => {
    const text = { component: { const: 'Text' }, text: { type: 'string' } }
    const cases: { place: string; document: JsonValue }[] = [
      { place: '/catalogId', document: { components: { Text: { properties: text } } } },
      {
        place: '/components/Text',
        document: { catalogId: 'c', components: { Text: { properties: { text: {} } } } },
      },
      {
        place: '/components/Surface',
        document: {
          catalogId: 'c',
          components: { Surface: { properties: { component: { const: 'Surface' } } } },
        },
      },
      {
        place: '/components/Text/properties/text/$ref',
        document: {
          catalogId: 'c',
          components: {
            Text: { properties: { ...text, text: { $ref: 'other_catalog.json#/$defs/Title' } } },
          },
        },
      },
      {
        place: '/components/Text/properties/text/$ref',
        document: {
          catalogId: 'c',
          components: {
            Text: {
              properties: { ...text, text: { $ref: 'common_types.json#/$defs/DynamicNumber' } },
            },
          },
        },
      },
      {
        place: '/components/Text/properties/meta/patternProperties',
        document: {
          catalogId: 'c',
          components: {
            Text: {
              properties: {
                ...text,
                meta: { type: 'object', patternProperties: { '^x': { type: 'string' } } },
              },
            },
          },
        },
      },
      {
        place: '/functions',
        document: {
          catalogId: 'c',
          components: { Text: { properties: text } },
          functions: { uppercase: { type: 'object' } },
        },
      },
      {
        place: '/components/Text/allowedChildren/1',
        document: {
          catalogId: 'c',
          components: { Text: { properties: text, allowedChildren: ['Text', 'Image'] } },
        },
      },
      {
        place: '/components/Text/allowedParents/0',
        document: {
          catalogId: 'c',
          components: { Text: { properties: text, allowedParents: ['Panel'] } },
        },
      },
    ]

    const network = denyNetwork()
    try {
      for (const { place, document } of cases) {
        let thrown: unknown
        try {
          readCatalog(document)
        } catch (error) {
          thrown = error
        }
        expect({ place, isConfigError: thrown instanceof LugosConfigError }).toEqual({
          place,
          isConfigError: true,
        })
        if (thrown instanceof LugosConfigError) {
          expect(thrown.code).toBe('config_invalid')
          expect(thrown.message).toContain(`\`${place}\``)
        }
      }
      expect(network.attempts).toEqual([])
    } finally {
      network.restore()
    }
  })

  it('given catalogue documents with a malformed shape, a keyword outside the subset (minLength, as in the guide) or a reference to themselves, when readCatalog reads each, then each throws LugosConfigError naming the place to fix', () => {
    const card = (properties: { [key: string]: JsonValue }): JsonValue => ({
      catalogId: 'c',
      components: { Card: { properties: { component: { const: 'Card' }, ...properties } } },
    })
    const loop: { [key: string]: unknown } = {}
    loop.self = loop
    const cases: { place: string; document: unknown }[] = [
      { place: '', document: 'catalogue.json' },
      { place: '/components', document: { catalogId: 'c' } },
      { place: '/components/Card', document: { catalogId: 'c', components: { Card: 3 } } },
      { place: '/functions', document: { catalogId: 'c', components: {}, functions: 'none' } },
      { place: '/$defs', document: { catalogId: 'c', components: {}, $defs: [] } },
      {
        place: '/$defs/Tone/additionalProperties',
        document: {
          catalogId: 'c',
          components: {},
          $defs: { Tone: { additionalProperties: 'no' } },
        },
      },
      {
        place: '/components/Card/properties/title/minLength',
        document: card({ title: { type: 'string', minLength: 1 } }),
      },
      {
        place: '/components/Card/properties/size/type',
        document: card({ size: { type: 'text' } }),
      },
      { place: '/components/Card/properties/size/items', document: card({ size: { items: 3 } }) },
      {
        place: '/components/Card/properties/size/oneOf/0/minimum',
        document: card({ size: { oneOf: [{ minimum: 1 }] } }),
      },
      {
        place: '/components/Card/properties/size/$ref',
        document: card({ size: { $ref: '#/$defs/Size' } }),
      },
      {
        place: '/components/Card/allowedParents',
        document: {
          catalogId: 'c',
          components: {
            Card: { properties: { component: { const: 'Card' } }, allowedParents: 'Surface' },
          },
        },
      },
      // The place of a document that refers to itself is cut short, never endless.
      { place: '/deep/self/self', document: { catalogId: 'c', components: {}, deep: loop } },
    ]
    for (const { place, document } of cases) {
      let named: string | undefined
      try {
        readCatalog(document)
      } catch (error) {
        if (error instanceof LugosConfigError) named = /at `([^`]*)`/.exec(error.message)?.[1]
      }
      expect({ place, named: named?.startsWith(place) }).toEqual({ place, named: true })
    }
  })
})
