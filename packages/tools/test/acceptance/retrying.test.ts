// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES20 to FR-RES22 (plan.md, M12; ADR 0015, section 9): retrying runs an idempotent tool
// again with the same context after a throw, tool_failed or tool_timeout, and leaves any other
// tool unchanged.
import {
  defineAgent,
  type Effect,
  isToolError,
  LugosConfigError,
  type ToolContext,
  toolElicitation,
  toolError,
} from '@lugos/core'
import { fakeModel, seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineTool, type RetryPolicy, retrying } from '../../src/index.ts'

type Outcome = 'throw' | 'tool_failed' | 'tool_timeout' | 'value'
const OUTCOMES: readonly Outcome[] = ['throw', 'tool_failed', 'tool_timeout', 'value']
const EFFECTS: readonly Effect[] = ['read', 'write', 'external']

/** What `execute` does for one outcome; a throw throws a fresh `Error` named after its attempt. */
function produce(outcome: Outcome, attempt: number): unknown {
  if (outcome === 'throw') throw new Error(`attempt ${attempt} threw`)
  if (outcome === 'value') return { attempt }
  return toolError(outcome, `attempt ${attempt} failed`)
}

/** A policy whose delays are 0 and whose sleep only counts. */
function countingPolicy(maxRetries: number) {
  const seen = { delays: 0, sleeps: 0 }
  const policy: RetryPolicy = {
    maxRetries,
    delayMs: () => {
      seen.delays++
      return 0
    },
    sleep: async () => {
      seen.sleeps++
    },
  }
  return { seen, policy }
}

function context(signal = new AbortController().signal): ToolContext {
  return { context: undefined, signal, step: 1, callId: 'call-1', idempotencyKey: 'run-1:1:0' }
}

/** Runs `execute` and returns its outcome as a value, or the error it threw. */
async function settle(run: () => unknown): Promise<{ value: unknown } | { thrown: unknown }> {
  try {
    return { value: await run() }
  } catch (thrown) {
    return { thrown }
  }
}

describe('FR-RES20: a tool that is not idempotent is never retried', () => {
  it('FR-RES20: given 200 tools generated with seededRandom(1212), idempotent absent or false, any effect, any outcome and any policy with maxRetries in 0 to 5, when retrying wraps each and one tool call runs through an agent, then retrying returns the tool itself and execute runs exactly once per tool call', async () => {
    const random = seededRandom(1212)
    for (let index = 0; index < 200; index++) {
      const outcome = random.pick(OUTCOMES)
      const idempotent = random.pick([undefined, false])
      const { seen, policy } = countingPolicy(random.int(0, 5))
      let executions = 0
      const tool = defineTool({
        name: 'lookup',
        description: 'Look a record up.',
        input: z.object({}),
        effect: random.pick(EFFECTS),
        ...(idempotent === undefined ? {} : { idempotent }),
        execute: () => produce(outcome, ++executions),
      })

      const wrapped = retrying(tool, policy)
      const agent = defineAgent({
        name: 'records',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          [
            { type: 'text-delta', delta: 'Done.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: [wrapped],
        budget: { maxSteps: 3 },
      })
      await agent.run('Look it up.').result

      const where = `case ${index}: ${outcome}, idempotent ${idempotent}, maxRetries ${policy.maxRetries}`
      expect(Object.is(wrapped, tool), where).toBe(true)
      expect(executions, where).toBe(1)
      expect(seen, where).toEqual({ delays: 0, sleeps: 0 })
    }
  })
})

describe('FR-RES21: an idempotent tool is retried with the same context', () => {
  it('FR-RES21: given an idempotent tool that returns tool_failed, throws, then returns a value, maxRetries 3 and a recording delayMs and sleep, when one tool call runs, then the result is the value, execute ran 3 times with equal idempotencyKey and callId, delayMs received 1 then 2, and sleep received their values and ctx.signal', async () => {
    const contexts: ToolContext[] = []
    const attempts: number[] = []
    const sleeps: { ms: number; signal: AbortSignal }[] = []
    const tool = defineTool({
      name: 'reserve',
      description: 'Reserve a book.',
      input: z.object({ bookId: z.string() }),
      effect: 'external',
      idempotent: true,
      execute: (_input, ctx) => {
        contexts.push(ctx)
        if (contexts.length === 1) return toolError('tool_failed', 'the catalogue is busy')
        if (contexts.length === 2) throw new Error('connection reset')
        return { reserved: true }
      },
    })
    const wrapped = retrying(tool, {
      maxRetries: 3,
      delayMs: (attempt) => {
        attempts.push(attempt)
        return attempt * 100
      },
      sleep: async (ms, signal) => {
        sleeps.push({ ms, signal })
      },
    })
    const agent = defineAgent({
      name: 'library',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-1', name: 'reserve', input: '{"bookId":"b-7"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Reserved.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [wrapped],
      budget: { maxSteps: 3 },
    })

    const results = []
    for await (const event of agent.run('Reserve b-7.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }

    expect(results).toEqual([
      { callId: 'call-1', name: 'reserve', kind: 'value', output: { reserved: true } },
    ])
    expect(contexts).toHaveLength(3)
    const [first] = contexts
    for (const ctx of contexts) {
      expect(ctx.idempotencyKey).toBe(first?.idempotencyKey)
      expect(ctx.callId).toBe('call-1')
    }
    expect(attempts).toEqual([1, 2])
    expect(sleeps.map(({ ms }) => ms)).toEqual([100, 200])
    for (const { signal } of sleeps) expect(signal).toBe(first?.signal)
  })

  it('FR-RES21: given the FR-RES20 cases with idempotent: true and a script of outcomes per attempt, when one tool call runs, then execute runs at most 1 + maxRetries times with equal idempotencyKey and callId, and the last outcome is the one returned or thrown', async () => {
    const random = seededRandom(1212)
    for (let index = 0; index < 200; index++) {
      const maxRetries = random.int(0, 5)
      const script = Array.from({ length: maxRetries + 1 }, () => random.pick(OUTCOMES))
      const { seen, policy } = countingPolicy(maxRetries)
      const contexts: ToolContext[] = []
      const produced: ({ value: unknown } | { thrown: unknown })[] = []
      const tool = defineTool({
        name: 'lookup',
        description: 'Look a record up.',
        input: z.object({}),
        effect: random.pick(EFFECTS),
        idempotent: true,
        execute: (_input, ctx) => {
          contexts.push(ctx)
          const attempt = contexts.length
          const outcome = settle(() => produce(script[attempt - 1] ?? 'value', attempt))
          return outcome.then((settled) => {
            produced.push(settled)
            if ('thrown' in settled) throw settled.thrown
            return settled.value
          })
        },
      })

      const ctx = context()
      const result = await settle(() => retrying(tool, policy).execute({}, ctx))

      const firstValue = script.indexOf('value')
      const expected = firstValue === -1 ? maxRetries + 1 : firstValue + 1
      const where = `case ${index}: ${script.join(', ')}`
      expect(contexts.length, where).toBe(expected)
      expect(contexts.length, where).toBeLessThanOrEqual(1 + maxRetries)
      for (const seenCtx of contexts) expect(seenCtx, where).toBe(ctx)
      expect(seen, where).toEqual({ delays: expected - 1, sleeps: expected - 1 })
      expect(result, where).toEqual(produced.at(-1))
      if ('thrown' in result) expect(result.thrown, where).toBeInstanceOf(Error)
      else if (script[expected - 1] !== 'value') expect(isToolError(result.value), where).toBe(true)
    }
  })
})

describe('FR-RES22: what is never retried, aborts and refused policies', () => {
  const reservable = (execute: (ctx: ToolContext) => unknown) =>
    defineTool({
      name: 'reserve',
      description: 'Reserve a book.',
      input: z.object({}),
      effect: 'external',
      idempotent: true,
      execute: (_input, ctx) => execute(ctx),
    })

  it('FR-RES22: given an idempotent tool returning input_invalid, output_invalid, denied, a toolElicitation or a value, when one tool call runs with maxRetries 3, then each is returned after one execution', async () => {
    const returned = [
      toolError('input_invalid', 'no such book'),
      toolError('output_invalid', 'bad record'),
      toolError('denied', 'not a member'),
      toolElicitation({ message: 'Which branch?', requestedSchema: { type: 'string' } }),
      { reserved: true },
    ]
    for (const value of returned) {
      const { seen, policy } = countingPolicy(3)
      let executions = 0
      const tool = reservable(() => {
        executions++
        return value
      })
      expect(await retrying(tool, policy).execute({}, context())).toBe(value)
      expect(executions).toBe(1)
      expect(seen).toEqual({ delays: 0, sleeps: 0 })
    }
  })

  it('FR-RES22: given a failure after which ctx.signal is aborted, when one tool call runs with maxRetries 3, then its last outcome is returned or thrown with no further attempt', async () => {
    for (const fail of [() => toolError('tool_failed', 'busy'), () => produce('throw', 1)]) {
      const controller = new AbortController()
      const { seen, policy } = countingPolicy(3)
      let executions = 0
      const tool = reservable(() => {
        executions++
        controller.abort(new Error('the user left'))
        return fail()
      })
      const result = await settle(() =>
        retrying(tool, policy).execute({}, context(controller.signal)),
      )
      if ('thrown' in result) expect(result.thrown).toEqual(new Error('attempt 1 threw'))
      else expect(result.value).toEqual(toolError('tool_failed', 'busy'))
      expect(executions).toBe(1)
      expect(seen).toEqual({ delays: 0, sleeps: 0 })
    }
  })

  it('FR-RES22: given a sleep that rejects with signal.reason, and the default sleep aborted while it waits, when one tool call runs, then the rejection propagates signal.reason and no further attempt runs', async () => {
    const reason = new Error('the user left')
    const controller = new AbortController()
    let executions = 0
    const tool = reservable(() => {
      executions++
      return toolError('tool_timeout', 'slow')
    })
    const rejecting = retrying(tool, {
      maxRetries: 3,
      delayMs: () => 10,
      sleep: (_ms, signal) => {
        controller.abort(reason)
        return Promise.reject(signal.reason)
      },
    })
    await expect(rejecting.execute({}, context(controller.signal))).rejects.toBe(reason)
    expect(executions).toBe(1)

    const later = new AbortController()
    // The default sleep waits on a timer: the abort comes while it waits, long before 60 s.
    const waiting = retrying(tool, {
      maxRetries: 3,
      delayMs: () => {
        setTimeout(() => later.abort(reason), 0)
        return 60_000
      },
    })
    await expect(waiting.execute({}, context(later.signal))).rejects.toBe(reason)
    expect(executions).toBe(2)
  })

  it('FR-RES22: given a sleep that resolves although ctx.signal aborted while it waited, when one tool call runs, then the last outcome is returned with no further attempt', async () => {
    const controller = new AbortController()
    let executions = 0
    const tool = reservable(() => {
      executions++
      return toolError('tool_failed', 'busy')
    })
    const careless = retrying(tool, {
      maxRetries: 3,
      delayMs: () => 10,
      sleep: async () => {
        controller.abort(new Error('the user left'))
      },
    })
    expect(await careless.execute({}, context(controller.signal))).toEqual(
      toolError('tool_failed', 'busy'),
    )
    expect(executions).toBe(1)
  })

  it('FR-RES22: given maxRetries of -1, 1.5 and NaN, when retrying is called, then it throws LugosConfigError', () => {
    const tool = reservable(() => ({ reserved: true }))
    for (const maxRetries of [-1, 1.5, Number.NaN]) {
      expect(() => retrying(tool, { maxRetries, delayMs: () => 0 })).toThrow(LugosConfigError)
    }
  })
})
