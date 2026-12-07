// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Elicitation (ADR 0007, section 4): a tool that asks the user, answered through a resume.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  ApprovalAnswer,
  JsonValue,
  Middleware,
  ModelStreamPart,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import {
  fixedClock,
  schema,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

type Question = { readonly question: string }
const requestedSchema = { type: 'object', properties: { name: { type: 'string' } } }

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** An agent with an `ask` tool that elicits, a `publish` tool that needs approval and `look`. */
function setup(turns: readonly (readonly ModelStreamPart[])[], middleware: Middleware[] = []) {
  const answers: (JsonValue | undefined)[] = []
  const ran: string[] = []
  const ask: Tool<Question> = {
    name: 'ask',
    description: 'Asks the user.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
    validate: schema(
      (value) =>
        typeof value === 'object' &&
        value !== null &&
        'question' in value &&
        typeof value.question === 'string'
          ? { question: value.question.trim() }
          : undefined,
      'question must be a string',
    ),
    effect: 'read',
    elicitation: (input) => ({ message: input.question, requestedSchema }),
    execute: (_, ctx) => {
      ran.push('ask')
      answers.push(ctx.answer)
      return { action: 'accept', content: ctx.answer ?? null }
    },
  }
  const plain = (name: string, needsApproval: boolean): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: name === 'publish' ? 'external' : 'read',
    needsApproval,
    execute: (_, ctx) => {
      ran.push(name)
      answers.push(ctx.answer)
      return `${name} done`
    },
  })
  const model = scriptedModel(turns)
  const agent = defineAgent({
    name: 'asker',
    model,
    tools: [ask, plain('publish', true), plain('look', false)],
    middleware,
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  return { agent, model, answers, ran }
}

const askTurn = toolTurn([['c1', 'ask', '{"question":"  Whose birthday? "}']])
const results = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

/** The interrupted state of a run whose model calls `ask`, after a JSON round trip. */
async function askedState(): Promise<SerializedRunState> {
  const { state, stopReason } = await setup([askTurn]).agent.run('Plan the party.').result
  expect(stopReason).toBe('interrupted')
  if (state === undefined) throw new Error('an interrupted run carries its state')
  return JSON.parse(JSON.stringify(state))
}

describe('elicitation', () => {
  it("FR-ASK1: given a tool with elicitation and no needsApproval called with a valid input, and the same call denied by beforeTool, when they run, then the first ends interrupted with one request whose elicitation is the tool's for the validated input, with the tool call and its effect, without running execute; the second never interrupts and the model receives the denied result", async () => {
    const first = setup([askTurn])
    const result = await first.agent.run('Plan the party.').result
    expect(result.stopReason).toBe('interrupted')
    expect(result.state?.approvals).toEqual([
      {
        requestId: expect.any(String),
        reason: expect.any(String),
        call: { callId: 'c1', name: 'ask', input: '{"question":"  Whose birthday? "}' },
        effect: 'read',
        elicitation: { message: 'Whose birthday?', requestedSchema },
      },
    ])
    expect(first.ran).toEqual([])

    const deny: Middleware = { beforeTool: () => ({ kind: 'deny', reason: 'No questions.' }) }
    const denied = setup([askTurn, textTurn(['Fine.'])], [deny])
    const events = await collect(denied.agent.run('Plan the party.'))
    expect(events.some((event) => event.type === 'interrupt')).toBe(false)
    expect(results(events)).toEqual([
      {
        callId: 'c1',
        name: 'ask',
        kind: 'denied',
        output: { code: 'denied', message: 'No questions.' },
      },
    ])
    expect(JSON.stringify(denied.model.requests[1]?.messages.at(-1))).toContain('No questions.')
    expect(denied.ran).toEqual([])
  })

  it('FR-ASK2: given the interrupted elicitation, a run interrupted by a tool approval and a tool without elicitation whose input holds an answer key, when they resume with content, input, no content, decline, or content and cancel on the approval, and the last tool is called, then content reaches ctx.answer once and the tool value goes to the model, the misfit answers throw LugosConfigError, the decline gives a denied result without running the tool, and the last tool sees no answer', async () => {
    const state = await askedState()
    const requestId = state.approvals[0]?.requestId ?? ''
    const resumeWith = (answer: ApprovalAnswer) => {
      const run = setup([askTurn, textTurn(['Thanks.'])])
      const go = () =>
        run.agent.run(undefined, { resume: state, approvals: { [requestId]: answer } })
      return { ...run, go }
    }

    const content = { name: 'Ada' }
    const accepted = resumeWith({ answer: 'approved', content })
    const events = await collect(accepted.go())
    expect(accepted.ran).toEqual(['ask'])
    expect(accepted.answers).toEqual([content])
    expect(results(events)).toEqual([
      { callId: 'c1', name: 'ask', kind: 'value', output: { action: 'accept', content } },
    ])
    expect(JSON.stringify(accepted.model.requests[0]?.messages.at(-1))).toContain('"Ada"')

    for (const answer of [
      { answer: 'approved', input: { question: 'Other?' } },
      { answer: 'approved' },
    ] as const) {
      const misfit = resumeWith(answer)
      expect(misfit.go).toThrow(LugosConfigError)
      expect(misfit.ran).toEqual([])
    }

    const declined = resumeWith({ answer: 'denied', action: 'decline' })
    const declinedEvents = await collect(declined.go())
    expect(results(declinedEvents)).toMatchObject([{ kind: 'denied', output: { code: 'denied' } }])
    expect(declined.ran).toEqual([])

    const publishing = setup([toolTurn([['p1', 'publish', '{}']])])
    const paused = await publishing.agent.run('Publish.').result
    const saved = paused.state
    if (saved === undefined) throw new Error('an interrupted run carries its state')
    const publishId = saved.approvals[0]?.requestId ?? ''
    for (const answer of [
      { answer: 'approved', content },
      { answer: 'denied', action: 'cancel' },
    ] as const) {
      const resume = () =>
        publishing.agent.run(undefined, {
          resume: saved,
          approvals: { [publishId]: answer },
        })
      expect(resume).toThrow(LugosConfigError)
    }

    const looking = setup([
      toolTurn([['l1', 'look', '{"answer":{"name":"Mallory"}}']]),
      textTurn(['Seen.']),
    ])
    await looking.agent.run('Look.').result
    expect(looking.ran).toEqual(['look'])
    expect(looking.answers).toEqual([undefined])
  })
})
