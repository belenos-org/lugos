// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check a form before showing it, and an answer before sending it, with the same rules the
// desk and the `ask` tool apply: MCP's form request (`parseElicitation`) and MCP's restricted form
// schema (`checkElicitation`). A user interface, or a server that relays MCP elicitations, uses
// them to refuse early. The rules are listed in the README (packages/hitl/README.md, "API
// surface", `askTool`, `parseElicitation` and `checkElicitation`).
import type { Elicitation, JsonSchema, JsonValue } from '@lugos/core'
import { askTool, checkElicitation, type Parsed, parseElicitation } from '@lugos/hitl'
import { describe, expect, expectTypeOf, it } from 'vitest'

const form = (properties: Record<string, JsonValue>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  required,
})

/** A form with one property of each kind MCP allows. */
const profile = form(
  {
    name: { type: 'string', minLength: 2, maxLength: 3 },
    age: { type: 'integer', minimum: 0, maximum: 130 },
    ratio: { type: 'number', maximum: 1 },
    ok: { type: 'boolean' },
    born: { type: 'string', format: 'date' },
    color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }] },
    size: { type: 'string', enum: ['s', 'm'], enumNames: ['Small', 'Medium'] },
    tags: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', enum: ['a', 'b'] } },
    topics: { type: 'array', items: { anyOf: [{ const: 'x', title: 'Ex' }] } },
  },
  ['name'],
)

describe('check a form and its answer', () => {
  it('given a form request from a model or an MCP server, when parseElicitation reads it, then a valid request gives its message and form, without mode, and anything else gives issues', () => {
    const request = { mode: 'form', message: 'Your profile?', requestedSchema: profile }
    const parsed = parseElicitation(request)
    expectTypeOf(parsed).toEqualTypeOf<Parsed<Elicitation>>()
    expect(parsed).toEqual({ value: { message: 'Your profile?', requestedSchema: profile } })

    for (const refused of [
      'Your profile?',
      { requestedSchema: profile },
      { ...request, content: { name: 'Ana' } },
      { ...request, mode: 'url' },
      { message: 'Where?', requestedSchema: form({ city: { type: 'object' } }) },
    ]) {
      const outcome = parseElicitation(refused)
      expect('issues' in outcome && outcome.issues.length > 0, JSON.stringify(refused)).toBe(true)
    }
  })

  it('given the ask tool, when its input is checked before the tool call runs, then it applies the same rule as parseElicitation', async () => {
    const validate = askTool().validate?.['~standard'].validate
    const request = { mode: 'form', message: 'Your profile?', requestedSchema: profile }
    expect(await validate?.(request)).toEqual({
      value: { message: 'Your profile?', requestedSchema: profile },
    })
    expect(await validate?.({ requestedSchema: profile })).toHaveProperty('issues')
  })

  it('given answers that fit the form, when checkElicitation checks them, then it finds no issue; string lengths count characters, not UTF-16 units', () => {
    expect(checkElicitation(profile, { name: 'Ana' })).toEqual([])
    expect(checkElicitation(profile, { name: '😀😀' })).toEqual([])
    const full = {
      name: 'Ana',
      age: 30,
      ratio: 0.5,
      ok: false,
      born: '1990-04-01',
      color: 'r',
      size: 'm',
      tags: ['a', 'b'],
      topics: ['x'],
    }
    expect(checkElicitation(profile, full)).toEqual([])
  })

  it.each([
    ['not an object', ['Ana']],
    ['a missing required property', { age: 1 }],
    ['an extra property', { name: 'Ana', city: 'Paris' }],
    ['a string too short', { name: 'A' }],
    ['a string too long', { name: 'Anaïs' }],
    ['a number given as a string', { name: 'Ana', age: '30' }],
    ['a fractional integer', { name: 'Ana', age: 1.5 }],
    ['a number below its minimum', { name: 'Ana', age: -1 }],
    ['a number above its maximum', { name: 'Ana', ratio: 2 }],
    ['a string for a boolean', { name: 'Ana', ok: 'true' }],
    ['a value outside the choices', { name: 'Ana', color: 'g' }],
    ['a duplicate choice', { name: 'Ana', tags: ['a', 'a'] }],
    ['too many choices', { name: 'Ana', tags: ['a', 'b', 'a'] }],
    ['too few choices', { name: 'Ana', tags: [] }],
    ['a choice that is not a string', { name: 'Ana', tags: [1] }],
  ])(
    'given an answer with %s, when checkElicitation checks it, then it lists an issue',
    (_, content) => {
      expect(checkElicitation(profile, content).length).toBeGreaterThan(0)
    },
  )

  it.each([
    ['a schema that is not an object form', { type: 'array' }],
    ['properties that are not an object', { type: 'object', properties: [] }],
    ['required naming no property', form({ a: { type: 'boolean' } }, ['b'])],
    ['a property that is not a schema', form({ a: 'string' })],
    ['an unknown type', form({ a: { type: 'null' } })],
    ['a non-string title', form({ a: { type: 'boolean', title: 1 } })],
    ['a negative minLength', form({ a: { type: 'string', minLength: -1 } })],
    ['a non-numeric maximum', form({ a: { type: 'number', maximum: '9' } })],
    ['an empty enum', form({ a: { type: 'string', enum: [] } })],
    ['enumNames of another length', form({ a: { type: 'string', enum: ['x'], enumNames: [] } })],
    ['an untitled option', form({ a: { type: 'string', oneOf: [{ const: 'x' }] } })],
    ['items with an extra key', form({ a: { type: 'array', items: { anyOf: [], type: 'x' } } })],
    ['items that are not an object', form({ a: { type: 'array', items: 'string' } })],
    ['items without type', form({ a: { type: 'array', items: { enum: ['x'] } } })],
    ['a default of the wrong type', form({ a: { type: 'boolean', default: 'yes' } })],
    ['a non-string $schema', { ...form({}), $schema: 1 }],
  ])(
    'given a form with %s, when checkElicitation checks any answer, then it lists an issue, as for no MCP form',
    (_, bad) => {
      expect(checkElicitation(bad, {}).length).toBeGreaterThan(0)
    },
  )
})
