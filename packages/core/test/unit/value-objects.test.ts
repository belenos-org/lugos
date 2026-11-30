// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import { LugosConfigError, toSerializableError } from '../../src/domain/errors.ts'
import { isJsonObject, isJsonValue } from '../../src/domain/json.ts'
import { requestByteLength } from '../../src/domain/model-call.ts'
import { addMoney } from '../../src/domain/money.ts'
import { resultFromEvents } from '../../src/domain/run-result.ts'
import { addUsage, zeroUsage } from '../../src/domain/usage.ts'

describe('JSON data', () => {
  it('accepts what JSON.parse returns and refuses what JSON cannot carry', () => {
    const parsed: unknown = JSON.parse('{"a":[1,"b",true,null,{"c":{}}]}')
    expect(isJsonValue(parsed)).toBe(true)
    expect(isJsonObject(parsed)).toBe(true)
    for (const value of [undefined, Number.NaN, Infinity, () => 1, [1, undefined], { a: 1n }]) {
      expect(isJsonValue(value)).toBe(false)
    }
    expect([isJsonObject([]), isJsonObject(null), isJsonObject('a')]).toEqual([false, false, false])
  })
})

describe('Usage', () => {
  it('adds token counts and keeps the estimated flag of either term', () => {
    const a = { inputTokens: 1, outputTokens: 2 }
    expect(addUsage(a, a)).toEqual({ inputTokens: 2, outputTokens: 4 })
    expect(addUsage(a, { ...a, estimated: true })).toEqual({
      inputTokens: 2,
      outputTokens: 4,
      estimated: true,
    })
    expect(addUsage({ ...a, estimated: true }, zeroUsage).estimated).toBe(true)
  })
})

describe('Money', () => {
  it('adds amounts of one currency and refuses to mix currencies', () => {
    expect(addMoney({ amount: 1, currency: 'EUR' }, { amount: 0.5, currency: 'EUR' })).toEqual({
      amount: 1.5,
      currency: 'EUR',
    })
    expect(() => addMoney({ amount: 1, currency: 'EUR' }, { amount: 1, currency: 'USD' })).toThrow(
      LugosConfigError,
    )
  })
})

describe('requestByteLength', () => {
  it('counts the UTF-8 bytes of the JSON request without its signal', () => {
    const request = {
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'é€' }] }],
      tools: [],
      toolChoice: 'auto' as const,
      responseFormat: { type: 'text' as const },
    }
    const json = JSON.stringify(request)
    expect(requestByteLength(request)).toBe(json.length + 1 + 2)
    expect(requestByteLength({ ...request, signal: new AbortController().signal })).toBe(
      requestByteLength(request),
    )
  })

  it('counts every message and separator of a longer transcript, and a request without messages', () => {
    const text = (value: string) => [{ type: 'text' as const, text: value }]
    const request = {
      responseFormat: { type: 'text' as const },
      messages: [
        { role: 'system' as const, content: 'Ünïcode "quoted"\n' },
        { role: 'user' as const, content: text('😀 \u2028') },
        { role: 'assistant' as const, content: text('ok') },
      ],
      tools: [],
      toolChoice: 'auto' as const,
    }
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
    expect(requestByteLength(request)).toBe(bytes(request))
    expect(requestByteLength({ ...request, messages: [] })).toBe(
      bytes({ ...request, messages: [] }),
    )
  })
})

describe('toSerializableError', () => {
  it('keeps name, message and a string code, and wraps non-errors', () => {
    const coded = Object.assign(new Error('nope'), { code: 'rate_limit' })
    expect(toSerializableError(coded)).toEqual({
      name: 'Error',
      message: 'nope',
      code: 'rate_limit',
    })
    expect(toSerializableError(Object.assign(new Error('x'), { code: 5 }))).toEqual({
      name: 'Error',
      message: 'x',
    })
    expect(toSerializableError('boom')).toEqual({ name: 'Error', message: 'boom' })
  })
})

describe('resultFromEvents', () => {
  it('folds usage, cost, the stop reason, the output, an error and an interrupt state', () => {
    const usage = { inputTokens: 1, outputTokens: 1 }
    const cost = { amount: 0.25, currency: 'EUR' }
    const state = {
      version: 1 as const,
      runId: 'r',
      agent: 'a',
      messages: [],
      step: 1,
      usage,
      pendingToolCalls: [],
      toolResults: [],
      approvals: [],
    }
    expect(
      resultFromEvents([
        { type: 'usage', usage, cost },
        { type: 'usage', usage, cost },
        { type: 'interrupt', request: { requestId: 'q', reason: 'approve' }, state },
        { type: 'run.finished', stopReason: 'interrupted' },
      ]),
    ).toEqual({
      usage: { inputTokens: 2, outputTokens: 2 },
      cost: { amount: 0.5, currency: 'EUR' },
      state,
      stopReason: 'interrupted',
    })
    const error = { name: 'Error', message: 'down' }
    expect(
      resultFromEvents([
        { type: 'usage', usage },
        { type: 'run.error', error },
      ]),
    ).toEqual({ usage, error })
  })
})
