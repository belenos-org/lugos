// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let the model ask the user a question through a form, as MCP's elicitation does, and
// give the model the answer. The README runs the nominal case (packages/hitl/README.md, "Asking
// the user"); this file shows who may answer, the answers the desk refuses, a declined or
// cancelled question, and a question asked next to a tool call that needs approval.
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { askTool, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const DAY = 86_400_000

/** The form the model sends: which edition, and an optional note. */
const question = {
  message: 'Which edition?',
  requestedSchema: {
    type: 'object',
    properties: { edition: { type: 'integer', minimum: 1 }, note: { type: 'string' } },
    required: ['edition'],
  },
}

/** A tool that publishes, and waits for an editor's approval. */
function publishTool(ran: string[]): Tool {
  return {
    name: 'publish',
    description: 'Publishes the review.',
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => {
      ran.push('publish')
      return 'published'
    },
  }
}

/** A run whose model asks the question and calls `publish` in the same step, then answers. */
async function askAndPublish(prefix: string) {
  const ran: string[] = []
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'ask', input: JSON.stringify(question) },
      { type: 'tool-call', callId: 'call-2', name: 'publish', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Published the second edition.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])
  const agent = defineAgent({
    name: 'reviewer',
    model,
    tools: [askTool(), publishTool(ran)],
    budget: { maxSteps: 4 },
    ids: sequentialIds(prefix),
  })
  const events: AgentEvent[] = []
  for await (const event of agent.run('Publish the review.')) events.push(event)
  const idOf = (tool: string) =>
    events.flatMap((event) =>
      event.type === 'interrupt' && event.request.call?.name === tool
        ? [event.request.requestId]
        : [],
    )[0] ?? ''
  return {
    agent,
    model,
    events,
    ran,
    ask: idOf('ask'),
    publish: idOf('publish'),
    runId: `${prefix}1`,
  }
}

/** The output of the `ask` tool call that the model receives in its next request. */
function askOutputSeenBy(model: ReturnType<typeof fakeModel>) {
  const parts = model.requests
    .at(-1)
    ?.messages.flatMap((message) => (message.role === 'tool' ? message.content : []))
  return parts?.find((part) => part.name === 'ask')?.output
}

describe('ask the user a question', () => {
  it("FR-ASK4: given a desk and a run that asks alice a question next to a tool approval for the editor, when it is recorded with and without asker, answered with valid, repeated, different, invalid, declined and foreign answers, and resumed, then the question is assigned to alice and the approval to the editor; recording without asker throws LugosConfigError; the valid answer is approved with content and action accept, its repeat returns the same record and different content conflict; the model receives { action: 'accept', content }; content the form refuses and an approval without content are invalid and leave the record pending; a decline is denied with action decline and reason declined; bob's answer is forbidden and leaves the record pending", async () => {
    const store = memoryApprovalStore()
    const desk = createApprovals({ store, clock: fixedClock(1_000) })
    const recording = { assignees: ['editor'], ttlMs: DAY, asker: 'alice' }

    // Recording: a question belongs to the user it asks, whatever `assignees` says.
    const first = await askAndPublish('a-')
    const elsewhere = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    await expect(
      elsewhere.record(first.events, { assignees: ['editor'], ttlMs: DAY }),
    ).rejects.toThrow(LugosConfigError)
    await desk.record(first.events, recording)
    expect(await desk.get(first.ask)).toMatchObject({
      elicitation: question,
      assignees: ['alice'],
      status: 'pending',
    })
    const approval = await desk.get(first.publish)
    expect(approval).toMatchObject({ assignees: ['editor'], status: 'pending' })
    expect(approval).not.toHaveProperty('elicitation')
    expect((await desk.queue({ assignee: 'alice' })).map(({ requestId }) => requestId)).toEqual([
      first.ask,
    ])

    // Answering: the content must fit the form; the same answer twice is one answer.
    const content = { edition: 2, note: 'ok' }
    const accepted = await desk.answer(first.ask, { actor: 'alice', answer: 'approved', content })
    expect(accepted).toMatchObject({
      kind: 'ok',
      record: { status: 'approved', content, action: 'accept', answeredBy: 'alice' },
    })
    expect(
      await desk.answer(first.ask, { actor: 'alice', answer: 'approved', content: { ...content } }),
    ).toEqual(accepted)
    expect(
      await desk.answer(first.ask, { actor: 'alice', answer: 'approved', content: { edition: 3 } }),
    ).toEqual({ kind: 'conflict', record: 'record' in accepted && accepted.record })

    // Resuming: the model receives MCP's result, and the approved tool runs.
    await desk.answer(first.publish, { actor: 'editor', answer: 'approved' })
    const ready = await desk.resumeOptions(first.runId)
    if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
    const result = await first.agent.run(undefined, {
      resume: ready.resume,
      approvals: ready.approvals,
    }).result
    expect(result.stopReason).toBe('end')
    expect(first.ran).toEqual(['publish'])
    expect(askOutputSeenBy(first.model)).toEqual({ action: 'accept', content })

    // Invalid answers write nothing.
    const second = await askAndPublish('b-')
    await desk.record(second.events, recording)
    const wrongType = { actor: 'alice', answer: 'approved', content: { edition: 'two' } } as const
    expect(await desk.answer(second.ask, wrongType)).toEqual({ kind: 'invalid' })
    expect(await desk.answer(second.ask, { actor: 'alice', answer: 'approved' })).toEqual({
      kind: 'invalid',
    })
    expect(await desk.get(second.ask)).toMatchObject({ status: 'pending', version: 0 })

    // Declining is a denial with MCP's action.
    const third = await askAndPublish('c-')
    await desk.record(third.events, recording)
    await desk.answer(third.ask, { actor: 'alice', answer: 'denied', action: 'decline' })
    expect(await desk.get(third.ask)).toMatchObject({
      status: 'denied',
      action: 'decline',
      reason: 'declined',
    })

    // Only the asker may answer; anyone else is forbidden and writes nothing.
    const fourth = await askAndPublish('d-')
    await desk.record(fourth.events, recording)
    expect(
      await desk.answer(fourth.ask, { actor: 'bob', answer: 'approved', content: { edition: 1 } }),
    ).toEqual({ kind: 'forbidden' })
    expect(await desk.get(fourth.ask)).toMatchObject({ status: 'pending', version: 0 })
  })

  it('given a question cancelled by the user, and another denied with a reason, when each run resumes, then the ask tool call is denied with reason cancelled and action cancel, or with the reason given', async () => {
    for (const [answer, expected] of [
      [
        { answer: 'denied', action: 'cancel' },
        { reason: 'cancelled', action: 'cancel' },
      ],
      [{ answer: 'denied', reason: 'Not now.' }, { reason: 'Not now.' }],
    ] as const) {
      const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
      const run = await askAndPublish('e-')
      await desk.record(run.events, { assignees: ['editor'], ttlMs: DAY, asker: 'alice' })
      await desk.answer(run.ask, { actor: 'alice', ...answer })
      await desk.answer(run.publish, { actor: 'editor', answer: 'denied' })
      const ready = await desk.resumeOptions(run.runId)
      expect(ready).toMatchObject({ approvals: { [run.ask]: { answer: 'denied', ...expected } } })
      if (!ready.ready) return
      const resumed: AgentEvent[] = []
      for await (const event of run.agent.run(undefined, ready)) resumed.push(event)
      const results = resumed.flatMap((event) =>
        event.type === 'tool.result' ? [event.result] : [],
      )
      expect(results.find(({ name }) => name === 'ask')).toMatchObject({
        kind: 'denied',
        output: { code: 'denied', message: expected.reason },
      })
    }
  })

  it('given answers that do not fit their request, when they are written, then content or an action on a tool approval, and an edited input on a question, are invalid', async () => {
    const desk = createApprovals({ store: memoryApprovalStore(), clock: fixedClock(1_000) })
    const run = await askAndPublish('f-')
    await desk.record(run.events, { assignees: ['editor'], ttlMs: DAY, asker: 'alice' })
    const misfits = [
      [run.publish, { actor: 'editor', answer: 'approved', content: { edition: 1 } }],
      [run.publish, { actor: 'editor', answer: 'denied', action: 'cancel' }],
      [run.ask, { actor: 'alice', answer: 'approved', input: {}, content: { edition: 1 } }],
    ] as const
    for (const [requestId, answer] of misfits) {
      expect(await desk.answer(requestId, answer)).toEqual({ kind: 'invalid' })
    }
  })

  it('given an application that resumes without the desk, when the ask tool call resumes with content its form refuses, then the tool checks it again and the model receives an input_invalid result', async () => {
    const run = await askAndPublish('g-')
    const [paused] = run.events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
    if (paused === undefined) throw new Error('the run was not interrupted')
    const result = await run.agent.run(undefined, {
      resume: paused.state,
      approvals: {
        [run.ask]: { answer: 'approved', content: { edition: 0 } },
        [run.publish]: { answer: 'denied' },
      },
    }).result
    expect(result.stopReason).toBe('end')
    expect(askOutputSeenBy(run.model)).toMatchObject({ code: 'input_invalid' })
  })

  it('given askTool with its own name and description, when an agent offers it, then the model sees that name, the tool only reads, and the default description warns against asking for secrets', () => {
    expect(askTool({ name: 'clarify', description: 'Ask the reader.' })).toMatchObject({
      name: 'clarify',
      description: 'Ask the reader.',
      effect: 'read',
    })
    expect(askTool().name).toBe('ask')
    expect(askTool().description).toMatch(/passwords, API keys, access tokens or payment/)
  })
})
