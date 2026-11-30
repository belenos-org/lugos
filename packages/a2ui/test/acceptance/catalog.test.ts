// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-UI4: readCatalog refuses, as configuration errors, the catalogues outside the M3 scope.

import type { JsonValue } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { readCatalog } from '../../src/index.ts'
import { catalogComponents, catalogDocument, component } from '../support/catalog.ts'

type Components = ReturnType<typeof catalogComponents>

/** The catalogue document with its components edited. */
function edited(edit: (components: Components) => void): JsonValue {
  const components = catalogComponents()
  edit(components)
  return catalogDocument(components)
}

function thrown(read: () => unknown): unknown {
  try {
    read()
  } catch (error) {
    return error
  }
  return undefined
}

describe('readCatalog', () => {
  it('FR-UI4: given catalogues without catalogId, with a component lacking its component constant, named Surface, with a $ref to another document or to an unsupported common type, with patternProperties, with non-empty functions, or with allowedChildren or allowedParents naming an unknown component, when readCatalog reads each under a scoped denyNetwork, then each throws LugosConfigError naming the place and no network attempt is recorded', () => {
    const { catalogId: _, ...anonymous } = catalogDocument()
    const cases: { place: string; document: JsonValue }[] = [
      { place: '/catalogId', document: anonymous },
      {
        place: '/components/Text',
        document: edited((components) => {
          delete components.Text.properties.component
        }),
      },
      {
        place: '/components/Surface',
        document: catalogDocument({
          ...catalogComponents(),
          Surface: component('Surface', {}, {}, []),
        }),
      },
      {
        place: '/components/Text/properties/text/$ref',
        document: edited((components) => {
          components.Text.properties.text = { $ref: 'other_catalog.json#/$defs/Title' }
        }),
      },
      {
        place: '/components/Text/properties/text/$ref',
        document: edited((components) => {
          components.Text.properties.text = { $ref: 'common_types.json#/$defs/DynamicNumber' }
        }),
      },
      {
        place: '/components/Badge/properties/meta/patternProperties',
        document: edited((components) => {
          components.Badge.properties.meta = {
            type: 'object',
            patternProperties: { '^x': { type: 'string' } },
          }
        }),
      },
      {
        place: '/functions',
        document: { ...catalogDocument(), functions: { uppercase: { type: 'object' } } },
      },
      {
        place: '/components/Card/allowedChildren/1',
        document: edited((components) => {
          components.Card.allowedChildren = ['Heading', 'Image']
        }),
      },
      {
        place: '/components/Heading/allowedParents/0',
        document: edited((components) => {
          components.Heading.allowedParents = ['Panel']
        }),
      },
    ]
    const scoped = denyNetwork()
    try {
      for (const { place, document } of cases) {
        const error = thrown(() => readCatalog(document))
        expect({ place, isConfigError: error instanceof LugosConfigError }).toEqual({
          place,
          isConfigError: true,
        })
        expect(error instanceof Error ? error.message : '').toContain(`\`${place}\``)
      }
      expect(scoped.attempts).toEqual([])
    } finally {
      scoped.restore()
    }
  })
})
