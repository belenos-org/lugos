// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal tests of MCP forms, the `ask` tool and the desk's elicitation answers on the sources,
// kept for the Node coverage thresholds of packages/hitl/src (the usage tests in test/usage/ run
// the built package, which Vitest's coverage does not measure). The user-facing behaviour is
// documented there.
import type { JsonSchema, JsonValue } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { askTool, checkElicitation, createApprovals, memoryApprovalStore } from '../../src/index.ts'
import { collect, interruptedRun, interrupts, textTurn } from '../support/runs.ts'

const form = (properties: Record<string, JsonValue>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  required,
})

describe('checkElicitation', () => {
  const schema = form(
    {
      name: { type: 'string', minLength: 2, maxLength: 3 },
      age: { type: 'integer', minimum: 0, maximum: 130 },
      ratio: { type: 'number', maximum: 1 },
      ok: { type: 'boolean' },
      color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }] },
      tags: {
        type: 'array',
        minItems: 1,
        maxItems: 2,
        items: { type: 'string', enum: ['a', 'b'] },
      },
    },
    ['name'],
  )

  it('accepts content of each type, counting string length in code points', () => {
    expect(checkElicitation(schema, { name: '😀😀' })).toEqual([])
    const full = { name: 'Ana', age: 30, ratio: 0.5, ok: false, color: 'r', tags: ['a', 'b'] }
    expect(checkElicitation(schema, full)).toEqual([])
  })

  it.each([
    ['not an object', ['Ana']],
    ['a missing required property', { age: 1 }],
    ['an extra property', { name: 'Ana', city: 'Paris' }],
    ['a string too short', { name: 'A' }],
    ['a string too long', { name: 'Anaïs' }],
    ['a coerced number', { name: 'Ana', age: '30' }],
    ['a fractional integer', { name: 'Ana', age: 1.5 }],
    ['a number above its maximum', { name: 'Ana', ratio: 2 }],
    ['a string for a boolean', { name: 'Ana', ok: 'true' }],
    ['a value outside the choices', { name: 'Ana', color: 'g' }],
    ['a duplicate choice', { name: 'Ana', tags: ['a', 'a'] }],
    ['too many choices', { name: 'Ana', tags: ['a', 'b', 'a'] }],
    ['too few choices', { name: 'Ana', tags: [] }],
    ['a choice that is not a string', { name: 'Ana', tags: [1] }],
  ])('refuses %s', (_, content) => {
    expect(checkElicitation(schema, content).length).toBeGreaterThan(0)
  })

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
  ])('treats %s as no MCP form', (_, bad) => {
    expect(checkElicitation(bad, {}).length).toBeGreaterThan(0)
  })
})

describe('askTool', () => {
  const tool = askTool({ name: 'clarify', description: 'Asks.' })
  const requestedSchema = form({ n: { type: 'integer' } }, ['n'])
  const ctx = {
    context: undefined,
    signal: new AbortController().signal,
    step: 1,
    callId: 'c',
    idempotencyKey: 'run-1:1:0',
  }

  it('takes its name and description, and refuses an answer its form does not accept', async () => {
    expect(tool).toMatchObject({ name: 'clarify', description: 'Asks.', effect: 'read' })
    expect(askTool().description).toMatch(/passwords, API keys, access tokens or payment/)
    const input = { message: 'How many?', requestedSchema }
    expect(tool.execute(input, { ...ctx, answer: { n: 2 } })).toEqual({
      action: 'accept',
      content: { n: 2 },
    })
    for (const answer of [undefined, { n: 'two' }]) {
      const refused = tool.execute(input, { ...ctx, ...(answer && { answer }) })
      expect(refused).toMatchObject({ code: 'input_invalid' })
    }
  })

  it('refuses an input that is not an object or has no message', async () => {
    const check = (value: unknown) => tool.validate?.['~standard'].validate(value)
    expect(await check('ask')).toHaveProperty('issues')
    expect(await check({ requestedSchema })).toHaveProperty('issues')
    expect(await check({ mode: 'form', message: 'Hi', requestedSchema })).toEqual({
      value: { message: 'Hi', requestedSchema },
    })
  })
})

const DAY = 86_400_000
const question = { message: 'How many?', requestedSchema: form({ n: { type: 'integer' } }, ['n']) }

async function askedRun(prefix: string) {
  const agent = defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'ask', input: JSON.stringify(question) },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      ],
      textTurn('Fine.'),
    ]),
    tools: [askTool()],
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds(prefix),
  })
  const events = await collect(agent.run('Ask.'))
  const [first] = interrupts(events)
  return { agent, events, requestId: first?.request.requestId ?? '', runId: first?.state.runId }
}

describe('the desk with elicitations', () => {
  it('needs an asker to record an elicitation, refuses any other actor, and stores a decline', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1) })
    const { events, requestId } = await askedRun('w-')
    await expect(desk.record(events, { assignees: ['ana'], ttlMs: DAY })).rejects.toThrow('asker')
    await desk.record(events, { assignees: [], ttlMs: DAY, asker: 'ana' })
    expect(await desk.answer(requestId, { actor: 'bob', answer: 'denied' })).toEqual({
      kind: 'forbidden',
    })
    const declined = await desk.answer(requestId, {
      actor: 'ana',
      answer: 'denied',
      action: 'decline',
    })
    expect(declined).toMatchObject({ record: { action: 'decline', reason: 'declined' } })
  })

  it('resumes an accepted elicitation with its content', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1) })
    const { events, requestId, runId } = await askedRun('z-')
    await desk.record(events, { assignees: [], ttlMs: DAY, asker: 'ana' })
    await desk.answer(requestId, { actor: 'ana', answer: 'approved', content: { n: 2 } })
    expect(await desk.resumeOptions(runId ?? '')).toMatchObject({
      ready: true,
      approvals: { [requestId]: { answer: 'approved', content: { n: 2 } } },
    })
  })

  it('refuses content or action on an approval request, and input on an elicitation', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1) })
    const { events, first } = await interruptedRun(['send'])
    await desk.record(events, { assignees: ['ana'], ttlMs: DAY })
    const { requestId } = first.request
    for (const answer of [
      { answer: 'approved', content: { n: 1 } },
      { answer: 'denied', action: 'cancel' },
    ] as const) {
      expect(await desk.answer(requestId, { actor: 'ana', ...answer })).toEqual({
        kind: 'invalid',
      })
    }
    const asked = await askedRun('x-')
    await desk.record(asked.events, { assignees: [], ttlMs: DAY, asker: 'ana' })
    const edited = { actor: 'ana', answer: 'approved', input: {}, content: { n: 1 } } as const
    expect(await desk.answer(asked.requestId, edited)).toEqual({ kind: 'invalid' })
  })

  it('resumes a cancelled elicitation as denied with its action, and one denied without', async () => {
    for (const [answer, expected] of [
      [
        { answer: 'denied', action: 'cancel' },
        { reason: 'cancelled', action: 'cancel' },
      ],
      [{ answer: 'denied', reason: 'Not now.' }, { reason: 'Not now.' }],
    ] as const) {
      const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1) })
      const { agent, events, requestId, runId } = await askedRun('y-')
      await desk.record(events, { assignees: [], ttlMs: DAY, asker: 'ana' })
      await desk.answer(requestId, { actor: 'ana', ...answer })
      const ready = await desk.resumeOptions(runId ?? '')
      expect(ready).toMatchObject({ approvals: { [requestId]: { answer: 'denied', ...expected } } })
      if (!ready.ready) return
      const resumed = await collect(agent.run(undefined, ready))
      expect(resumed.find((event) => event.type === 'tool.result')).toMatchObject({
        result: { kind: 'denied' },
      })
    }
  })

  it('release unclaims a run claimed at its version, so it can be claimed again', async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(1) })
    const { events, first, runId } = await interruptedRun(['send'])
    await desk.record(events, { assignees: ['ana'], ttlMs: DAY })
    await desk.answer(first.request.requestId, { actor: 'ana', answer: 'approved' })
    const claimed = await desk.resumeOptions(runId)
    if (!claimed.ready) throw new Error('not claimed')

    await desk.release(runId, claimed.version + 1)
    expect(await desk.resumeOptions(runId)).toEqual({ ready: false, reason: 'claimed' })
    await desk.release(runId, claimed.version)
    expect(await store.loadRun(runId)).toMatchObject({ claimed: false, state: first.state })
    const again = await desk.resumeOptions(runId)
    expect(again).toMatchObject({ ready: true, approvals: claimed.approvals })

    const version = (await store.loadRun(runId))?.version ?? 0
    await desk.release(runId, version)
    await desk.release('unknown', 1)
    expect(await desk.resumeOptions(runId)).toMatchObject({ ready: true })
  })
})
