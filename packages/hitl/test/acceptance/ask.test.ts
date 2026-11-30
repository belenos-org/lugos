// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Elicitation through the `ask` tool and the desk (ADR 0007, section 4): FR-ASK3 and FR-ASK4,
// through real agent runs and the reference memory store.
import type { AgentEvent, ApprovalRecord, JsonValue, ModelStreamPart } from '@lugos/core'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { askTool, createApprovals, memoryApprovalStore } from '../../src/index.ts'
import {
  approvalTools,
  collect,
  interrupts,
  runIdOf,
  stopReasonOf,
  textTurn,
} from '../support/runs.ts'

const DAY = 86_400_000

/** A reply that calls the named tools with the given inputs, in order. */
function callTurn(calls: readonly (readonly [string, JsonValue])[]): ModelStreamPart[] {
  return [
    ...calls.map(
      ([name, input], index): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${name}-${index + 1}`,
        name,
        input: JSON.stringify(input),
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

const toolResults = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

/** One property of each MCP primitive and enum schema kind, as MCP 2026-07-28 spells them. */
const primitives: Record<string, JsonValue> = {
  email: { type: 'string', format: 'email' },
  uri: { type: 'string', format: 'uri' },
  date: { type: 'string', format: 'date' },
  dateTime: { type: 'string', format: 'date-time', title: 'When', description: 'A time.' },
  text: { type: 'string', minLength: 1, maxLength: 40, default: 'Ana' },
  number: { type: 'number', minimum: 0, maximum: 10.5, default: 1.5 },
  integer: { type: 'integer', minimum: 1, maximum: 5 },
  boolean: { type: 'boolean', default: true },
  untitledSingle: { type: 'string', enum: ['red', 'green'], default: 'red' },
  titledSingle: {
    type: 'string',
    oneOf: [
      { const: 'r', title: 'Red' },
      { const: 'g', title: 'Green' },
    ],
  },
  untitledMulti: {
    type: 'array',
    minItems: 1,
    maxItems: 2,
    items: { type: 'string', enum: ['a', 'b', 'c'] },
    default: ['a'],
  },
  titledMulti: { type: 'array', items: { anyOf: [{ const: 'a', title: 'A' }] } },
  legacy: { type: 'string', enum: ['x', 'y'], enumNames: ['Ex', 'Why'] },
}

const form = (properties: Record<string, JsonValue>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required: [...required],
})

const valid = Object.entries(primitives).map(([key, schema]) => ({
  message: `Give ${key}.`,
  requestedSchema: form({ [key]: schema }, [key]),
}))

const name = form({ name: { type: 'string' } })
const invalid: readonly JsonValue[] = [
  {
    message: 'Nested.',
    requestedSchema: form({
      address: { type: 'object', properties: { city: { type: 'string' } } },
    }),
  },
  {
    message: 'Objects.',
    requestedSchema: form({
      people: { type: 'array', items: { type: 'object', properties: { n: { type: 'string' } } } },
    }),
  },
  { message: 'Ref.', requestedSchema: form({ name: { $ref: '#/$defs/name' } }) },
  { message: 'Pattern.', requestedSchema: form({ name: { type: 'string', pattern: '^a' } }) },
  { message: 'Format.', requestedSchema: form({ ip: { type: 'string', format: 'ipv4' } }) },
  { mode: 'url', message: 'Url.', requestedSchema: name },
  { message: 'Pre-filled.', requestedSchema: name, content: { name: 'Ana' } },
]

describe('askTool', () => {
  it("FR-ASK3: given askTool() in an agent, scripted ask calls whose requestedSchema uses each MCP primitive (string with each format, number, integer, boolean, untitled and titled single-select, untitled and titled multi-select, legacy enumNames), and calls with a nested object property, an array of objects, a $ref, an unknown keyword, a format outside MCP's list, mode: 'url', or an extra input key such as content, when they run, then each valid call interrupts, with elicitation { message, requestedSchema } equal to the input, and each invalid call gets an input_invalid result, the run continues, and nothing interrupts", async () => {
    const asking = defineAgent({
      name: 'assistant',
      model: fakeModel([callTurn(valid.map((input) => ['ask', input])), textTurn('Not asked.')]),
      tools: [askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds('a-'),
    })
    const asked = await collect(asking.run('Ask me.'))
    expect(stopReasonOf(asked)).toBe('interrupted')
    expect(interrupts(asked).map(({ request }) => request.elicitation)).toEqual(valid)
    for (const { request } of interrupts(asked)) {
      expect(request).toMatchObject({ effect: 'read', call: { name: 'ask' } })
    }

    const model = fakeModel([
      callTurn(invalid.map((input) => ['ask', input])),
      textTurn('I will not ask.'),
    ])
    const refusing = defineAgent({
      name: 'assistant',
      model,
      tools: [askTool()],
      budget: { maxSteps: 6 },
      clock: fixedClock(0),
      ids: sequentialIds('b-'),
    })
    const refused = await collect(refusing.run('Ask me.'))
    expect(interrupts(refused)).toEqual([])
    expect(stopReasonOf(refused)).toBe('end')
    const results = toolResults(refused)
    expect(results).toHaveLength(invalid.length)
    for (const result of results) {
      expect(result).toMatchObject({ kind: 'error', output: { code: 'input_invalid' } })
    }
    expect(model.requests).toHaveLength(2)
  })
})

const question = {
  message: 'Which edition?',
  requestedSchema: {
    type: 'object',
    properties: { edition: { type: 'integer', minimum: 1 }, note: { type: 'string' } },
    required: ['edition'],
  },
}

/** A run whose reply calls `ask` and an approval tool, interrupted with both requests. */
async function askAndPublish(prefix: string) {
  const model = fakeModel([
    callTurn([
      ['ask', question],
      ['publish', { to: 'publish' }],
    ]),
    textTurn('Published.'),
  ])
  const ran: string[] = []
  const agent = defineAgent({
    name: 'assistant',
    model,
    tools: [askTool(), ...approvalTools(['publish'], ran)],
    budget: { maxSteps: 6 },
    clock: fixedClock(0),
    ids: sequentialIds(prefix),
  })
  const events = await collect(agent.run('Publish it.'))
  const idOf = (tool: string) =>
    interrupts(events).find(({ request }) => request.call?.name === tool)?.request.requestId ?? ''
  return { agent, model, events, ask: idOf('ask'), publish: idOf('publish'), ran }
}

describe('the desk and elicitation', () => {
  it("FR-ASK4: given a desk; an ask interrupt recorded with asker: 'alice' and assign giving ['editor'], alongside a tool approval request; the same elicitation recorded without asker. Answers: content valid against the schema, the same content again, different content; on a second run, content that fails the schema and an approval without content, written through desk.answer; on a third, { answer: 'denied', action: 'decline' }; on a fourth, alice's elicitation answered by bob, when they are recorded, answered and resumed, then the elicitation record holds elicitation and assignees: ['alice'], the approval record ['editor']; recording without asker throws LugosConfigError. The accepted answer is approved with content and action: 'accept'; the repeat returns the same record and the different content { kind: 'conflict' }; the resumed ask gives the model { action: 'accept', content }. The two invalid answers return { kind: 'invalid' } and the record stays pending. The declined record is denied with action: 'decline' and reason declined. bob's answer returns { kind: 'forbidden' } and the record stays pending", async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(1_000) })
    const options = { assignees: ['editor'], ttlMs: DAY, asker: 'alice' }

    const first = await askAndPublish('a-')
    await desk.record(first.events, options)
    expect(await store.get(first.ask)).toMatchObject({
      elicitation: question,
      assignees: ['alice'],
      status: 'pending',
    })
    const approval = await store.get(first.publish)
    expect(approval).toMatchObject({ assignees: ['editor'], status: 'pending' })
    expect(approval).not.toHaveProperty('elicitation')

    const bare = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    await expect(bare.record(first.events, { assignees: ['editor'], ttlMs: DAY })).rejects.toThrow(
      LugosConfigError,
    )

    const content = { edition: 2, note: 'ok' }
    const accepted = await desk.answer(first.ask, { actor: 'alice', answer: 'approved', content })
    expect(accepted).toMatchObject({
      kind: 'ok',
      record: { status: 'approved', content, action: 'accept', answeredBy: 'alice' },
    })
    expect(
      await desk.answer(first.ask, { actor: 'alice', answer: 'approved', content: { ...content } }),
    ).toEqual(accepted)
    const different = await desk.answer(first.ask, {
      actor: 'alice',
      answer: 'approved',
      content: { edition: 3 },
    })
    expect(different).toEqual({ kind: 'conflict', record: 'record' in accepted && accepted.record })

    await desk.answer(first.publish, { actor: 'editor', answer: 'approved' })
    const ready = await desk.resumeOptions(runIdOf(first.events) ?? '')
    expect(ready).toMatchObject({ ready: true })
    if (!ready.ready) return
    const resumed = await collect(
      first.agent.run(undefined, { resume: ready.resume, approvals: ready.approvals }),
    )
    expect(stopReasonOf(resumed)).toBe('end')
    expect(first.ran).toEqual(['publish'])
    const sent = first.model.requests[1]?.messages.flatMap((message) =>
      message.role === 'tool' ? message.content : [],
    )
    expect(sent?.find((part) => part.name === 'ask')?.output).toEqual({
      action: 'accept',
      content,
    })

    const second = await askAndPublish('b-')
    await desk.record(second.events, options)
    expect(
      await desk.answer(second.ask, {
        actor: 'alice',
        answer: 'approved',
        content: { edition: 'two' },
      }),
    ).toEqual({ kind: 'invalid' })
    expect(await desk.answer(second.ask, { actor: 'alice', answer: 'approved' })).toEqual({
      kind: 'invalid',
    })
    expect(await desk.get(second.ask)).toMatchObject({ status: 'pending', version: 0 })

    const third = await askAndPublish('c-')
    await desk.record(third.events, options)
    await desk.answer(third.ask, { actor: 'alice', answer: 'denied', action: 'decline' })
    expect(await desk.get(third.ask)).toMatchObject({
      status: 'denied',
      action: 'decline',
      reason: 'declined',
    })

    const fourth = await askAndPublish('d-')
    await desk.record(fourth.events, options)
    expect(
      await desk.answer(fourth.ask, { actor: 'bob', answer: 'approved', content: { edition: 1 } }),
    ).toEqual({ kind: 'forbidden' })
    const untouched: ApprovalRecord | undefined = await desk.get(fourth.ask)
    expect(untouched).toMatchObject({ status: 'pending', version: 0 })
  })
})
