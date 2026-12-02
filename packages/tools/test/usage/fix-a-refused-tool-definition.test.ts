// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: fix a tool definition that defineTool refuses. A broken definition throws
// LugosConfigError when the tool is defined, before any agent runs, so it fails at startup.
import { LugosConfigError } from '@lugos/core'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const base = {
  name: 'find_events',
  description: 'List events in a city.',
  input: z.object({ city: z.string() }),
  effect: 'read',
  execute: () => [],
} as const

describe('fix a refused tool definition', () => {
  it('FR-TL5: given a maxResultBytes below the minimum of 64 or not an integer, when defineTool is called, then it throws LugosConfigError naming the tool; 64 is accepted', () => {
    expect(() => defineTool({ ...base, maxResultBytes: 63 })).toThrow(LugosConfigError)
    expect(() => defineTool({ ...base, maxResultBytes: 63 })).toThrow(/find_events/)
    expect(() => defineTool({ ...base, maxResultBytes: 100.5 })).toThrow(LugosConfigError)
    expect(() => defineTool({ ...base, maxResultBytes: 64 })).not.toThrow()
  })

  it('given a timeoutMs that is not a positive number, when defineTool is called, then it throws LugosConfigError naming the tool', () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => defineTool({ ...base, timeoutMs })).toThrow(LugosConfigError)
    }
    expect(() => defineTool({ ...base, timeoutMs: 0 })).toThrow(/find_events/)
    expect(() => defineTool({ ...base, timeoutMs: 1 })).not.toThrow()
  })

  it('given a schema with a type JSON Schema cannot express, such as a date, when defineTool is called, then it throws LugosConfigError: send an ISO string instead', () => {
    expect(() => defineTool({ ...base, input: z.object({ when: z.date() }) })).toThrow(
      LugosConfigError,
    )
    expect(() => defineTool({ ...base, input: z.object({ when: z.iso.datetime() }) })).not.toThrow()
  })

  it('given a Standard Schema whose JSON Schema form is not a JSON object, when defineTool is called, then it throws LugosConfigError', () => {
    const schema = z.object({ city: z.string() })
    // A schema library whose converter gives something that is not a JSON object once serialized.
    const notAnObject = {
      '~standard': {
        ...schema['~standard'],
        jsonSchema: { input: () => ({ toJSON: () => [] }), output: () => ({}) },
      },
    }
    expect(() => defineTool({ ...base, input: notAnObject })).toThrow(LugosConfigError)
  })
})
