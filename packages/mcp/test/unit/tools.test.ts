// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A pure rule of the package on an input the wire never carries but the types allow: an
// inputSchema that is not JSON (JSON text cannot hold `undefined`), so no public seam shows it.
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { schemaOf } from '../../src/domain/tools.ts'

describe('the pure rules', () => {
  it('keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool', () => {
    const inputSchema = { type: 'object', properties: { tags: { type: 'array', items: [] } } }
    expect(schemaOf({ name: 'tagged', inputSchema })).toBe(inputSchema)
    expect(() => schemaOf({ name: 'odd', inputSchema: { default: undefined } })).toThrow(
      LugosConfigError,
    )
    expect(() => schemaOf({ name: 'odd', inputSchema: 'object' })).toThrow(/odd/)
  })
})
