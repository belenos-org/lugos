// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: map a run's events to AG-UI events without a server, for example to write them to
// another transport or to replay a stored run. `aguiEvents` is a pure function: the same events
// always give the same AG-UI events, with no clock, no ids and no I/O. `aguiHandler` streams
// exactly this mapping (see serve-an-agent-to-an-ag-ui-client.test.ts).
import { type AguiEventsOptions, aguiEvents } from '@lugos/ag-ui'
import { type AgentEvent, defineAgent, LugosError, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

const ids: AguiEventsOptions = { threadId: 'thread-1', runId: 'run-1' }

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks a word up.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ hits: 2 }),
}

/** Every event of a run, in order, as `agent.run` yields them. */
async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('mapping run events with aguiEvents', () => {
  it('given the events of a run that streams text, calls a tool and answers, when aguiEvents maps them twice, then both results are equal and each message, tool call and step is closed before the next one opens', async () => {
    const agent = defineAgent({
      name: 'dictionary',
      model: fakeModel([
        [
          { type: 'text-delta', delta: 'Let me ' },
          { type: 'text-delta', delta: 'look.' },
          { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{"word":"lugos"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Two entries.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [lookup],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds('lugos-'),
    })
    const events = await eventsOf(agent.run('What does lugos mean?'))

    const mapped = aguiEvents(events, ids)

    expect(aguiEvents(events, ids)).toEqual(mapped)
    expect(mapped.map((event) => event.type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END', // any event other than a text delta closes the open message
      'CUSTOM', // lugos.usage, the model call's usage
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'STEP_FINISHED', // a new step closes the open one
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'CUSTOM',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ])
    expect(mapped[1]).toEqual({ type: 'STEP_STARTED', stepName: 'step-1' })
    // The tool call streams its whole input, and its result is the JSON text the model receives.
    expect(mapped.slice(7, 11)).toMatchObject([
      { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'lookup' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"word":"lugos"}' },
      { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
      {
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'call-1',
        messageId: 'call-1-result',
        content: '{"hits":2}',
      },
    ])
  })

  it('given runs that stop on max_steps, fail on a provider error, or report no usage, when they are mapped, then RUN_FINISHED says cancelled with the stop reason, RUN_ERROR carries a generic message and the code, and an estimated usage stays out of the totals', async () => {
    const call = { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{}' } as const
    const toolCalls = { type: 'finish', finishReason: { unified: 'tool-calls' } } as const
    const run = (script: Parameters<typeof fakeModel>[0], maxSteps = 4) =>
      eventsOf(
        defineAgent({
          name: 'dictionary',
          model: fakeModel(script),
          tools: [lookup],
          budget: { maxSteps },
        }).run('Look it up.'),
      )

    const stopped = aguiEvents(await run([[call, toolCalls]], 1), ids)
    expect(stopped.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'cancelled' },
      metadata: { lugos: { stopReason: 'max_steps' } },
    })

    const failing = await run([
      [call, { ...toolCalls, usage: { inputTokens: 10, outputTokens: 5 } }],
      [
        {
          type: 'error',
          error: new LugosError('provider_error', 'SECRET upstream said 502'),
          requestSent: false,
        },
      ],
    ])
    const failed = aguiEvents(failing, ids)
    // The error's message stays on the server; the client reads only its code.
    expect(failed.at(-1)).toEqual({
      type: 'RUN_ERROR',
      message: 'The run failed (provider_error).',
      code: 'provider_error',
      usage: [{ inputTokens: 10, outputTokens: 5 }],
    })
    expect(JSON.stringify(failed)).not.toContain('SECRET')

    const unmetered = aguiEvents(
      await run([
        [
          { type: 'text-delta', delta: 'Hi.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      ids,
    )
    expect(unmetered.find((event) => event.type === 'CUSTOM')).toMatchObject({
      name: 'lugos.usage',
      value: { usage: { estimated: true } },
    })
    expect(unmetered.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } })
    expect(unmetered.at(-1)).not.toHaveProperty('usage')
  })

  it('given a stored event log whose run.error has no code, when it is replayed through aguiEvents, then RUN_ERROR says only that the run failed and nothing follows it', () => {
    const log: AgentEvent[] = [
      { type: 'run.started', runId: 'lugos-1', agent: 'dictionary' },
      { type: 'run.error', error: { name: 'Error', message: 'SECRET stack trace' } },
      { type: 'run.finished', stopReason: 'end' },
    ]

    expect(aguiEvents(log, ids).slice(1)).toEqual([
      {
        type: 'RUN_ERROR',
        message: 'The run failed.',
        usage: [{ inputTokens: 0, outputTokens: 0 }],
      },
    ])
  })

  it('given a reply that afterModel denies and a tool call that beforeTool denies, when the runs are mapped, then only a reply with text that afterModel rejected is marked lugos.discarded, and the denied tool call gets a result with the reason', async () => {
    const reply = [
      { type: 'text-delta', delta: 'I will remove it.' },
      { type: 'tool-call', callId: 'call-1', name: 'lookup', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ] as const
    const rejected = await eventsOf(
      defineAgent({
        name: 'dictionary',
        model: fakeModel([reply]),
        tools: [lookup],
        budget: { maxSteps: 4 },
        middleware: [{ afterModel: () => ({ kind: 'deny', reason: 'Off topic.' }) }],
      }).run('Remove it.'),
    )
    const toolDenied = await eventsOf(
      defineAgent({
        name: 'dictionary',
        model: fakeModel([
          reply,
          [
            { type: 'text-delta', delta: 'I may not.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: [lookup],
        budget: { maxSteps: 4 },
        middleware: [{ beforeTool: () => ({ kind: 'deny', reason: 'Not allowed.' }) }],
      }).run('Remove it.'),
    )

    // The client already showed the text: lugos.discarded tells it to strike that message out.
    const first = aguiEvents(rejected, ids)
    const messageId = first.find((event) => event.type === 'TEXT_MESSAGE_START')?.messageId
    expect(first).toContainEqual({ type: 'CUSTOM', name: 'lugos.discarded', value: { messageId } })
    expect(first.at(-1)).toMatchObject({ metadata: { lugos: { stopReason: 'denied' } } })
    expect(JSON.stringify(first)).not.toContain('Off topic.')

    const second = aguiEvents(toolDenied, ids)
    expect(
      second.filter((event) => event.type === 'CUSTOM' && event.name === 'lugos.discarded'),
    ).toEqual([])
    expect(second.find((event) => event.type === 'TOOL_CALL_RESULT')).toMatchObject({
      toolCallId: 'call-1',
      content: expect.stringContaining('Not allowed.'),
    })
    expect(second.at(-1)).toMatchObject({ result: 'I may not.' })

    // A text-less reply that afterModel denies discards nothing: the earlier step's text stands.
    const laterDenied = await eventsOf(
      defineAgent({
        name: 'dictionary',
        model: fakeModel([
          reply,
          [
            { type: 'tool-call', callId: 'call-2', name: 'lookup', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
        ]),
        tools: [lookup],
        budget: { maxSteps: 4 },
        middleware: [
          {
            afterModel: ({ step }) =>
              step === 2 ? { kind: 'deny', reason: 'No.' } : { kind: 'proceed' },
          },
        ],
      }).run('Remove it.'),
    )
    const third = aguiEvents(laterDenied, ids)
    expect(
      third.filter((event) => event.type === 'CUSTOM' && event.name === 'lugos.discarded'),
    ).toEqual([])
    expect(
      third.find((event) => event.type === 'TOOL_CALL_START' && event.toolCallId === 'call-2'),
    ).toBeUndefined()
    expectTypeOf<Parameters<typeof aguiEvents>[1]>().toEqualTypeOf<AguiEventsOptions>()
  })

  it('given the stored events of a run paused on an approval, and of another paused by beforeModel, when aguiEvents maps them, the first with its recorded expiry, then each RUN_FINISHED lists one interrupt per request with its id, reason, expiry and effect, and neither carries the instructions of the agent', async () => {
    const publish: Tool = { ...lookup, name: 'publish', effect: 'write', needsApproval: true }
    const events = await eventsOf(
      defineAgent({
        name: 'editor',
        instructions: 'SECRET instructions',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
        ]),
        tools: [publish],
        budget: { maxSteps: 2 },
      }).run('Publish it.'),
    )
    const [request] = events.flatMap((event) => (event.type === 'interrupt' ? [event.request] : []))

    // `interrupts` gives the expiry your store recorded for each request, by requestId.
    const mapped = aguiEvents(events, {
      ...ids,
      interrupts: { [request?.requestId ?? '']: { expiresAt: '2200-01-01T00:00:00.000Z' } },
    })

    expect(mapped.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: 'thread-1',
      runId: 'run-1',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: request?.requestId,
            reason: 'tool_approval',
            message: request?.reason,
            toolCallId: 'call-1',
            expiresAt: '2200-01-01T00:00:00.000Z',
            metadata: { lugos: { effect: 'write' } },
          },
        ],
      },
      metadata: { lugos: { stopReason: 'interrupted' } },
    })
    expect(JSON.stringify(mapped)).not.toContain('SECRET')

    // A middleware interrupt asks about no tool call: reason approval, no effect, no expiry here.
    const checked = aguiEvents(
      await eventsOf(
        defineAgent({
          name: 'editor',
          model: fakeModel([]),
          budget: { maxSteps: 2 },
          middleware: [{ beforeModel: () => ({ kind: 'interrupt', reason: 'Check first.' }) }],
        }).run('Publish it.'),
      ),
      ids,
    ).at(-1)
    expect(checked).toMatchObject({
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: expect.any(String), reason: 'approval', message: 'Check first.' }],
      },
    })
    expect(JSON.stringify(checked)).not.toContain('toolCallId')
  })
})
