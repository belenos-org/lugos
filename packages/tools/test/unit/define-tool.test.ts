// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// defineTool edges: pass-through fields, coded errors, timeouts and configuration errors.
import type { ToolContext } from '@lugos/core'
import { LugosConfigError, toolError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineTool } from '../../src/index.ts'

const ctx = (signal = new AbortController().signal): ToolContext => ({
  context: undefined,
  signal,
  step: 1,
  callId: 'call-1',
  idempotencyKey: 'run-1:1:0',
})
const base = { name: 'probe', description: 'Probe.', input: z.object({}) } as const

describe('defineTool', () => {
  it('passes effect, needsApproval and the input validator through to the core tool', async () => {
    const approve = (input: { readonly id: string }) => input.id === 'x'
    const tool = defineTool({
      ...base,
      input: z.object({ id: z.string() }),
      effect: 'write',
      needsApproval: approve,
      execute: () => 'done',
    })
    expect(tool.effect).toBe('write')
    expect(tool.needsApproval).toBe(approve)
    expect(await tool.validate?.['~standard'].validate({ id: 'x' })).toEqual({ value: { id: 'x' } })
    expect('needsApproval' in defineTool({ ...base, effect: 'read', execute: () => 1 })).toBe(false)
  })

  it('takes an explicit { schema, validate } as given', () => {
    const validate = z.object({ id: z.string() })
    const schema = { type: 'object', properties: { id: { type: 'string' } } }
    const tool = defineTool({
      ...base,
      input: { schema, validate },
      effect: 'read',
      execute: () => 1,
    })
    expect(tool.inputSchema).toBe(schema)
    expect(tool.validate).toBe(validate)
  })

  it('returns a coded error from execute unchanged, past the output schema and the cap', async () => {
    const failed = toolError('tool_failed', 'x'.repeat(200))
    const tool = defineTool({
      ...base,
      effect: 'read',
      output: z.string(),
      maxResultBytes: 64,
      execute: () => failed,
    })
    expect(await tool.execute({}, ctx())).toBe(failed)
  })

  it('returns the validated output, and a result within the cap or without JSON text as is', async () => {
    const trimmed = defineTool({
      ...base,
      effect: 'read',
      output: z.string().trim(),
      maxResultBytes: 64,
      execute: () => '  ok  ',
    })
    expect(await trimmed.execute({}, ctx())).toBe('ok')
    const nothing = defineTool({
      ...base,
      effect: 'read',
      maxResultBytes: 64,
      execute: () => undefined,
    })
    expect(await nothing.execute({}, ctx())).toBeUndefined()
  })

  it('returns a value that settles before the default timeout', async () => {
    const quick = defineTool({ ...base, effect: 'read', timeoutMs: 60_000, execute: () => 'fast' })
    expect(await quick.execute({}, ctx())).toBe('fast')
  })

  it('returns tool_timeout when the tool rejects on its timed-out signal, or the signal was already aborted', async () => {
    const rejecting = defineTool({
      ...base,
      effect: 'read',
      timeoutMs: 5,
      timeoutSignal: () => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')),
      execute: (_input, { signal }) => Promise.reject(signal.reason),
    })
    expect(await rejecting.execute({}, ctx())).toMatchObject({ code: 'tool_timeout' })
  })

  it('rethrows a failure that is not a timeout, with or without timeoutMs', async () => {
    const boom = new Error('boom')
    const timed = defineTool({
      ...base,
      effect: 'read',
      timeoutMs: 5,
      timeoutSignal: () => new AbortController().signal,
      execute: () => {
        throw boom
      },
    })
    await expect(timed.execute({}, ctx())).rejects.toBe(boom)
    const plain = defineTool({
      ...base,
      effect: 'read',
      execute: () => {
        throw boom
      },
    })
    await expect(plain.execute({}, ctx())).rejects.toBe(boom)
    const aborted = new AbortController()
    aborted.abort()
    const cancelled = defineTool({
      ...base,
      effect: 'read',
      timeoutMs: 5,
      timeoutSignal: () => new AbortController().signal,
      execute: (_input, { signal }) => Promise.reject(signal.reason),
    })
    await expect(cancelled.execute({}, ctx(aborted.signal))).rejects.toBe(aborted.signal.reason)
  })

  it('refuses a non-positive timeoutMs, a fractional maxResultBytes and a schema with no JSON form', () => {
    const tool = { ...base, effect: 'read', execute: () => 1 } as const
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => defineTool({ ...tool, timeoutMs })).toThrow(LugosConfigError)
    }
    expect(() => defineTool({ ...tool, maxResultBytes: 100.5 })).toThrow(LugosConfigError)
    expect(() => defineTool({ ...tool, input: z.object({ when: z.date() }) })).toThrow(
      LugosConfigError,
    )
    const listed = z.object({})
    const asArray = {
      '~standard': {
        ...listed['~standard'],
        jsonSchema: { input: () => ({ toJSON: () => [] }), output: () => ({}) },
      },
    }
    expect(() => defineTool({ ...tool, input: asArray })).toThrow(LugosConfigError)
  })
})
