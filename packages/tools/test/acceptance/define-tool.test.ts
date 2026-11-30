// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// defineTool (ADR 0004, section 2): FR-TL1 to FR-TL6, through a real agent run.
import { isToolError, LugosConfigError, toolError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineTool } from '../../src/index.ts'
import {
  agentCalling,
  codeOf,
  collect,
  isRecord,
  results,
  utf8Length,
  wellFormed,
} from '../support/runs.ts'

const trip = z.object({ city: z.string(), days: z.number().int().default(1) })

describe('defineTool', () => {
  it('FR-TL1: given a tool defined from a Standard Schema with JSON Schema support, when it is defined and called with invalid input, then its inputSchema is the draft-2020-12 input form and the invalid call returns input_invalid without running the tool', async () => {
    const calls: unknown[] = []
    const plan = defineTool({
      name: 'plan',
      description: 'Plans a trip.',
      input: trip,
      effect: 'read',
      execute: (input) => {
        calls.push(input)
        return 'planned'
      },
    })
    const inputForm = JSON.parse(
      JSON.stringify(trip['~standard'].jsonSchema.input({ target: 'draft-2020-12' })),
    )
    const outputForm = JSON.parse(
      JSON.stringify(trip['~standard'].jsonSchema.output({ target: 'draft-2020-12' })),
    )
    expect(plan.inputSchema).toEqual(inputForm)
    expect(plan.inputSchema).not.toEqual(outputForm)
    expect(plan.inputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')

    const { agent, model } = agentCalling(plan, '{"city":3}')
    const events = await collect(agent.run('Plan a trip.'))
    expect(model.requests[0]?.tools).toEqual([
      { name: 'plan', description: 'Plans a trip.', inputSchema: inputForm },
    ])
    const [result] = results(events)
    expect(result?.kind).toBe('error')
    expect(codeOf(result)).toBe('input_invalid')
    expect(calls).toEqual([])
  })

  it('FR-TL2: given a tool with an output schema that returns an invalid value, when it runs, then an error result output_invalid goes back to the model and the run continues', async () => {
    const count = defineTool({
      name: 'count',
      description: 'Counts.',
      input: z.object({}),
      output: z.number().int(),
      effect: 'read',
      execute: () => 1.5,
    })
    const { agent, model } = agentCalling(count, '{}')
    const run = agent.run('Count.')
    const events = await collect(run)
    const [result] = results(events)
    expect(result?.kind).toBe('error')
    expect(codeOf(result)).toBe('output_invalid')
    expect(model.requests).toHaveLength(2)
    const sent = model.requests[1]?.messages.at(-1)
    expect(sent?.role).toBe('tool')
    const { output, stopReason } = await run.result
    expect([output, stopReason]).toEqual(['Done.', 'end'])
  })

  it('FR-TL3: given a tool with timeoutMs and an injected timeout signal whose work outlasts it, when the timeout fires, then the tool signal is aborted, tool_timeout goes back and the run continues; a run abort still ends with aborted', async () => {
    const timer = new AbortController()
    const asked: number[] = []
    let seen: AbortSignal | undefined
    const slow = defineTool({
      name: 'slow',
      description: 'Never finishes on its own.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 50,
      timeoutSignal: (ms) => {
        asked.push(ms)
        return timer.signal
      },
      execute: (_input, { signal }) => {
        seen = signal
        timer.abort(new DOMException('timed out', 'TimeoutError'))
        return new Promise<never>(() => {})
      },
    })
    const { agent } = agentCalling(slow, '{}')
    const run = agent.run('Go.')
    const [result] = results(await collect(run))
    expect(asked).toEqual([50])
    expect(seen?.aborted).toBe(true)
    expect(result?.kind).toBe('error')
    expect(codeOf(result)).toBe('tool_timeout')
    expect((await run.result).stopReason).toBe('end')

    const caller = new AbortController()
    let own: AbortSignal | undefined
    const held = defineTool({
      name: 'held',
      description: 'Waits for the run to be aborted.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 50,
      timeoutSignal: () => new AbortController().signal,
      execute: (_input, { signal }) => {
        own = signal
        caller.abort()
        return new Promise<never>(() => {})
      },
    })
    const aborted = agentCalling(held, '{}').agent.run('Go.', { signal: caller.signal })
    expect((await aborted.result).stopReason).toBe('aborted')
    expect(own?.aborted).toBe(true)
  })

  it('FR-TL4: given a result larger than maxResultBytes, including multi-byte and escape-heavy text, when it is returned, then it is { truncated, originalBytes, preview }, valid JSON, at most maxResultBytes once serialized, with no split character', async () => {
    const texts = [
      'é🎭字'.repeat(200),
      '"\\\n\t\u0001'.repeat(200),
      'a🎭"\\'.repeat(150),
      '🎭'.repeat(300),
    ]
    // A sweep of caps, so that some cut lands inside a surrogate pair and inside an escape.
    const cases = texts.flatMap((text) =>
      Array.from({ length: 24 }, (_, step) => ({ text, maxResultBytes: 100 + step })),
    )
    for (const { text, maxResultBytes } of cases) {
      const big = defineTool({
        name: 'big',
        description: 'Returns a large text.',
        input: z.object({}),
        effect: 'read',
        maxResultBytes,
        execute: () => ({ text }),
      })
      const [result] = results(await collect(agentCalling(big, '{}').agent.run('Go.')))
      const original = JSON.stringify({ text })
      expect(result?.kind).toBe('value')
      const output = result?.output
      if (!isRecord(output)) throw new Error('the result is not an object')
      expect(Object.keys(output)).toEqual(['truncated', 'originalBytes', 'preview'])
      expect(output.truncated).toBe(true)
      expect(output.originalBytes).toBe(utf8Length(original))
      const serialized = JSON.stringify(output)
      expect(JSON.parse(serialized)).toEqual(output)
      expect(utf8Length(serialized)).toBeLessThanOrEqual(maxResultBytes)
      const { preview } = output
      if (typeof preview !== 'string') throw new Error('the preview is not a string')
      expect(preview.length).toBeGreaterThan(0)
      expect(original.startsWith(preview)).toBe(true)
      expect(wellFormed(preview)).toBe(true)
    }
  })

  it('FR-TL5: given a schema without JSON Schema support and without { schema, validate }, or a maxResultBytes below the minimum, when defineTool is called, then it throws LugosConfigError', () => {
    const bare = {
      '~standard': { version: 1, vendor: 'bare', validate: (value: unknown) => ({ value }) },
    } as const
    const base = {
      name: 'bare',
      description: 'Bare.',
      effect: 'read',
      execute: () => null,
    } as const
    // @ts-expect-error: a Standard Schema without JSON Schema support is refused.
    expect(() => defineTool({ ...base, input: bare })).toThrow(LugosConfigError)
    expect(() =>
      defineTool({ ...base, input: { schema: { type: 'object' }, validate: bare } }),
    ).not.toThrow()
    expect(() => defineTool({ ...base, input: z.object({}), maxResultBytes: 63 })).toThrow(
      LugosConfigError,
    )
    expect(() => defineTool({ ...base, input: z.object({}), maxResultBytes: 64 })).not.toThrow()
  })

  it('FR-TL6: given a tool defined from a typed schema, when its execute is written, then its input parameter has the inferred type and a wrong use fails type-checking', async () => {
    const received: string[] = []
    const plan = defineTool({
      name: 'plan',
      description: 'Plans a trip.',
      input: trip,
      effect: 'read',
      execute: ({ city, days }) => {
        const named: string = city
        const counted: number = days
        // @ts-expect-error: city is a string, not a number.
        const wrong: number = city
        received.push(named, String(counted), String(wrong))
        return days > 0 ? 'ok' : toolError('tool_failed', 'no days')
      },
    })
    await collect(agentCalling(plan, '{"city":"Paris"}').agent.run('Plan.'))
    expect(received).toEqual(['Paris', '1', 'Paris'])
  })

  it("FR-RV1: given isToolError imported from @lugos/core, a defineTool tool with an output schema that returns toolError('tool_failed', …) and one that returns a plain { code: 'tool_failed', message } object its schema refuses, when isToolError is called and the tools run, then isToolError is true for toolError values and false for the plain object, null and a string, the first tool's error result reaches the model unchanged and the second gets output_invalid", async () => {
    const plain = { code: 'tool_failed', message: 'The source is down.' }
    expect(isToolError(toolError('tool_failed', 'The source is down.'))).toBe(true)
    for (const value of [plain, null, 'tool_failed']) expect(isToolError(value)).toBe(false)

    const fetching = (value: unknown) =>
      defineTool({
        name: 'fetch',
        description: 'Fetches a page.',
        input: z.object({}),
        output: z.object({ title: z.string() }),
        effect: 'read',
        execute: () => value,
      })
    const coded = agentCalling(fetching(toolError('tool_failed', 'The source is down.')), '{}')
    const [failed] = results(await collect(coded.agent.run('Fetch.')))
    expect(failed).toMatchObject({ kind: 'error', output: plain })
    expect(JSON.stringify(coded.model.requests[1]?.messages.at(-1))).toContain(
      JSON.stringify(plain),
    )

    const pretending = agentCalling(fetching(plain), '{}')
    const [refused] = results(await collect(pretending.agent.run('Fetch.')))
    expect(refused?.kind).toBe('error')
    expect(codeOf(refused)).toBe('output_invalid')
  })

  it("FR-IK2: given defineTool with effect: 'external' and idempotent: true; the same without idempotent, when the tools are built, then the first tool's idempotent is true; the second's is undefined", () => {
    const notify = {
      name: 'notify',
      description: 'Notifies a subscriber.',
      input: z.object({}),
      effect: 'external',
      execute: () => 'sent',
    } as const
    expect(defineTool({ ...notify, idempotent: true }).idempotent).toBe(true)
    expect(defineTool(notify).idempotent).toBeUndefined()
    expect('idempotent' in defineTool(notify)).toBe(false)
  })
})
