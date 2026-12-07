// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: describe a component's properties with the supported JSON Schema subset (type, const,
// enum, oneOf, $ref into the catalogue's own $defs), and know how checkMessages reads them:
// https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2ui/README.md#supported-scope
import { checkMessages, readCatalog } from '@lugos/a2ui'
import type { JsonValue } from '@lugos/core'
import { describe, expect, it } from 'vitest'

const catalog = readCatalog({
  catalogId: 'example.com:booking',
  $defs: {
    // A shape that refers to itself never ends: checking against it must still stop.
    Loop: { $ref: '#/$defs/Loop' },
    Fork: { oneOf: [{ $ref: '#/$defs/Fork' }, { $ref: '#/$defs/Fork' }] },
  },
  components: {
    Slot: {
      allowedParents: ['Surface'],
      properties: {
        component: { const: 'Slot' },
        preset: { const: { theme: 'dark', density: [1, 2] } },
        guests: { type: 'integer' },
        // A property that may be left empty: a date, or null.
        deadline: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        size: { enum: ['small', 'large'] },
        table: { enum: [{ seats: 2, window: true }] },
        // 'today' matches both forms: oneOf wants exactly one.
        when: { oneOf: [{ type: 'string' }, { enum: ['today', 'tomorrow'] }] },
        looping: { $ref: '#/$defs/Loop' },
        forking: { $ref: '#/$defs/Fork' },
      },
      required: ['component'],
    },
  },
})

const slot = (fields: { [key: string]: JsonValue }): JsonValue[] => [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'booking',
      catalogId: 'example.com:booking',
      components: [{ id: 'root', component: 'Slot', ...fields }],
    },
  },
]

const paths = (fields: { [key: string]: JsonValue }) =>
  checkMessages(catalog, slot(fields)).map((error) => error.path)

describe('describe properties with the schema subset', () => {
  it('given a catalogue with type, const, enum, oneOf and self-referencing $defs, when checkMessages checks values against them, then integer refuses a fraction, null accepts only null, const and enum compare by value whatever the key order, oneOf needs exactly one matching form, and a $ref that never ends gives an error instead of hanging', () => {
    expect(paths({ preset: { density: [1, 2], theme: 'dark' }, size: 'small' })).toEqual([])
    expect(paths({ preset: { theme: 'dark', density: [2, 1] } })).toEqual([
      '/0/createSurface/components/0/preset',
    ])
    expect(paths({ size: 'huge' })).toEqual(['/0/createSurface/components/0/size'])
    expect(paths({ table: { window: true, seats: 2 } })).toEqual([])
    expect(paths({ table: { window: true, seats: 4 } })).toEqual([
      '/0/createSurface/components/0/table',
    ])
    expect(paths({ guests: 2 })).toEqual([])
    expect(paths({ guests: 1.5 })).toEqual(['/0/createSurface/components/0/guests'])
    expect(paths({ deadline: '2026-12-24' })).toEqual([])
    expect(paths({ deadline: null })).toEqual([])
    expect(paths({ deadline: 0 })).toEqual(['/0/createSurface/components/0/deadline'])

    expect(paths({ when: 'next week' })).toEqual([])
    const [twice] = checkMessages(catalog, slot({ when: 'today' }))
    expect(twice).toMatchObject({
      code: 'VALIDATION_FAILED',
      path: '/0/createSurface/components/0/when',
      message: expect.stringContaining('2 of the allowed forms'),
    })

    expect(paths({ looping: 'x' })).toEqual(['/0/createSurface/components/0/looping'])
    expect(paths({ forking: 'x' })).toEqual(['/0/createSurface/components/0/forking'])
  })
})
