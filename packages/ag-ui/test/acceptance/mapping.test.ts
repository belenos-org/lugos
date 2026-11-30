// SPDX-License-Identifier: CECILL-C
// The AG-UI mapping and its SSE framing (ADR 0006, sections 3 and 4): FR-AG1 to FR-AG3, through
// the package's entry point, the AG-UI event schema and the official client.
import { EventSchemas } from '@ag-ui/core/schemas'
import type { Agent, AgentEvent, StopReason } from '@lugos/core'
import { resultFromEvents } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { aguiEvents, aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runClient, runRequest, typesOf } from '../support/client.ts'
import {
  abortingModel,
  agentOver,
  collect,
  failure,
  reply,
  scripted,
  tool,
} from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }

/** A handler that starts every run with the same input. */
const serve = (agent: Agent) => aguiHandler({ agent, start: () => ({ input: 'Question' }) })

/** The frames of one served run, read raw. */
async function served(agent: Agent, signal?: AbortSignal) {
  const response = await serve(agent)(runRequest(runBody('t1', 'r1'), signal))
  const text = await response.text()
  return { response, text, frames: parseFrames(text) }
}

const runIdOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0]

const DELTAS = ['Line one\n\nline two', '\r\n', 'a\u2028b', 'data: not a frame', 'café 🌍 日本語']

const firstRun = () =>
  scripted(
    [
      reply(DELTAS, [{ callId: 'call-1', name: 'lookup', input: '{"q":"x"}' }]),
      reply(['Done.'], [], { inputTokens: 20, outputTokens: 3 }),
    ],
    { tools: [tool('lookup', { hits: 2 })] },
  ).agent

describe('FR-AG1', () => {
  it("FR-AG1: given a scripted run with client ids t1 and r1 and a price table, whose first reply streams awkward text and calls a tool and whose second ends, and a variant without usage, when aguiEvents maps it twice and it is served and read by the client, then the mappings are identical and ordered, carry both run ids, each model call's usage and cost, a success with the output and RunResult's usage, pass the schema, are framed one per data line, and the client completes", async () => {
    const events = await collect(firstRun().run('Question'))
    const mapped = aguiEvents(events, IDS)
    expect(aguiEvents(events, IDS)).toEqual(mapped)
    expect(typesOf(mapped)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      ...DELTAS.map(() => 'TEXT_MESSAGE_CONTENT'),
      'TEXT_MESSAGE_END',
      'CUSTOM',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'STEP_FINISHED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'CUSTOM',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ])
    expect(mapped[0]).toEqual({
      type: 'RUN_STARTED',
      threadId: 't1',
      runId: 'r1',
      protocolVersion: '1.0',
      metadata: { lugos: { runId: runIdOf(events) } },
    })
    const usages = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
    expect(usages.every((event) => event.cost !== undefined)).toBe(true)
    expect(mapped.filter((event) => event.type === 'CUSTOM')).toEqual(
      usages.map(({ usage, cost }) => ({
        type: 'CUSTOM',
        name: 'lugos.usage',
        value: { usage, cost },
      })),
    )
    const result = resultFromEvents(events)
    expect(result.usage.estimated).toBeUndefined()
    expect(mapped.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: 't1',
      runId: 'r1',
      outcome: { type: 'success' },
      result: result.output,
      usage: [{ inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }],
      metadata: { lugos: { stopReason: 'end' } },
    })

    const variantEvents = await collect(scripted([reply(['Hi.'], [], null)]).agent.run('Q'))
    expect(resultFromEvents(variantEvents).usage.estimated).toBe(true)
    const variant = aguiEvents(variantEvents, IDS)
    expect(variant.at(-1)?.type).toBe('RUN_FINISHED')
    expect(variant.at(-1)).not.toHaveProperty('usage')
    for (const event of [...mapped, ...variant])
      expect(() => EventSchemas.parse(event)).not.toThrow()

    const { response, text, frames } = await served(firstRun())
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(text.split('\n\n').slice(0, -1)).toEqual(
      mapped.map((event) => `data: ${JSON.stringify(event)}`),
    )
    expect(frames).toEqual(mapped)

    const client = await runClient(serve(firstRun()), IDS)
    expect(client.events.at(-1)?.type).toBe('RUN_FINISHED')
    expect(client.result).toBe('Done.')
    expect(client.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Done.' })
  })
})

const call = { callId: 'call-1', name: 'lookup' }
const lookup = tool('lookup')

/** Runs ending with each stop reason that AG-UI calls cancelled; `abort` stops the run. */
const cancelling: readonly {
  readonly stopReason: StopReason
  readonly agent: (abort: () => void) => Agent
}[] = [
  {
    stopReason: 'max_steps',
    agent: () =>
      scripted([reply(['Looking.'], [call]), reply(['Never.'])], {
        tools: [lookup],
        budget: { maxSteps: 1 },
      }).agent,
  },
  {
    stopReason: 'budget',
    agent: () =>
      scripted([reply(['Looking.'], [call]), reply(['Never.'])], {
        tools: [lookup],
        budget: { maxSteps: 5, maxInputTokens: 300 },
      }).agent,
  },
  { stopReason: 'aborted', agent: (abort) => agentOver(abortingModel('Partial', abort)) },
  {
    stopReason: 'denied',
    agent: () =>
      scripted([reply(['Looking.'], [call])], {
        tools: [lookup],
        middleware: [{ afterModel: () => ({ kind: 'deny', reason: 'Not this.' }) }],
      }).agent,
  },
]

/** The run ends cancelled with `stopReason`, after closing every message and step it opened. */
function expectCancelled(events: readonly { readonly type: string }[], stopReason: StopReason) {
  const types = typesOf(events)
  expect(types).toContain('TEXT_MESSAGE_START')
  expect(types).toContain('STEP_STARTED')
  expect(types.filter((type) => type === 'TEXT_MESSAGE_END')).toHaveLength(
    types.filter((type) => type === 'TEXT_MESSAGE_START').length,
  )
  expect(types.filter((type) => type === 'STEP_FINISHED')).toHaveLength(
    types.filter((type) => type === 'STEP_STARTED').length,
  )
  expect(types.indexOf('RUN_FINISHED')).toBe(types.length - 1)
  expect(events.at(-1)).toMatchObject({
    outcome: { type: 'cancelled' },
    metadata: { lugos: { stopReason } },
  })
}

const SENTINEL = 'SENTINEL-provider-internals-7f3a'
const failingRun = (requestSent: boolean) =>
  scripted([reply(['Looking.'], [call]), failure(SENTINEL, requestSent)], { tools: [lookup] }).agent

describe('FR-AG2', () => {
  it('FR-AG2: given runs ending with max_steps, budget, aborted during a text stream and denied, a run whose second model call fails unsent with a sentinel and provider_error, and a variant that fails sent without usage, when they are mapped and served, then the first four end cancelled with their stop reason after closing every message and step, the failure ends with a fixed RUN_ERROR carrying RunResult usage and nothing after it and no sentinel, the variant has no usage, and the client completes each stream', async () => {
    for (const { stopReason, agent } of cancelling) {
      const controller = new AbortController()
      const events = await collect(
        agent(() => controller.abort()).run('Question', { signal: controller.signal }),
      )
      expectCancelled(aguiEvents(events, IDS), stopReason)

      const request = new AbortController()
      expectCancelled(
        (
          await served(
            agent(() => request.abort()),
            request.signal,
          )
        ).frames,
        stopReason,
      )
      const client = new AbortController()
      const read = await runClient(serve(agent(() => client.abort())), IDS, {
        signal: client.signal,
      })
      expectCancelled(read.events, stopReason)
    }

    const events = await collect(failingRun(false).run('Question'))
    const result = resultFromEvents(events)
    expect(result.usage.estimated).toBeUndefined()
    const mapped = aguiEvents(events, IDS)
    const runError = {
      type: 'RUN_ERROR',
      message: 'The run failed (provider_error).',
      code: 'provider_error',
      usage: [{ inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }],
    }
    expect(mapped.at(-1)).toEqual(runError)
    expect(aguiEvents([...events, { type: 'run.finished', stopReason: 'end' }], IDS)).toEqual(
      mapped,
    )
    expect(JSON.stringify(mapped)).not.toContain(SENTINEL)
    const { text, frames } = await served(failingRun(false))
    expect(frames).toEqual(mapped)
    expect(text).not.toContain(SENTINEL)
    expect((await runClient(serve(failingRun(false)), IDS)).events.at(-1)).toEqual(runError)

    const variantEvents = await collect(failingRun(true).run('Question'))
    expect(resultFromEvents(variantEvents).usage.estimated).toBe(true)
    const variant = aguiEvents(variantEvents, IDS)
    expect(variant.at(-1)).toEqual({
      type: 'RUN_ERROR',
      message: 'The run failed (provider_error).',
      code: 'provider_error',
    })
    const servedVariant = await served(failingRun(true))
    expect(servedVariant.frames.at(-1)).toEqual(variant.at(-1))
    expect(servedVariant.text).not.toContain(SENTINEL)
    expect((await runClient(serve(failingRun(true)), IDS)).events.at(-1)).toEqual(variant.at(-1))
  })
})

const AFTER_SENTINEL = 'SENTINEL-after-model-feedback-91c2'
const toolRun = () =>
  scripted(
    [
      reply(
        [],
        [
          { callId: 'call-deny', name: 'remove' },
          { callId: 'call-guide', name: 'nudge' },
          { callId: 'call-crash', name: 'crash' },
        ],
      ),
      reply(['Here is a draft.'], [{ callId: 'call-guided', name: 'lookup' }]),
      reply(['Final.']),
    ],
    {
      tools: [tool('remove'), tool('nudge'), tool('crash', {}, 'CRASH-MESSAGE'), lookup],
      middleware: [
        {
          beforeTool: (_ctx, { name }) =>
            name === 'remove'
              ? { kind: 'deny', reason: 'DENY-REASON' }
              : name === 'nudge'
                ? { kind: 'guide', feedback: 'GUIDE-FEEDBACK' }
                : { kind: 'proceed' },
          afterModel: ({ step }) =>
            step === 2 ? { kind: 'guide', feedback: AFTER_SENTINEL } : { kind: 'proceed' },
        },
      ],
    },
  )

describe('FR-AG3', () => {
  it('FR-AG3: given a run with a beforeTool deny, a beforeTool guide and a throwing tool, then a streamed reply calling a tool that afterModel guides with a sentinel, then a second reply, when it is mapped and served, then each TOOL_CALL_RESULT content is the JSON text of what the model receives, the guided message ends normally and is followed by lugos.discarded right at the decision, its tool call produces no event, the sentinel is in no frame, and the client completes', async () => {
    const { model, agent } = toolRun()
    const events = await collect(agent.run('Question'))
    const mapped = aguiEvents(events, IDS)

    const received = new Map(
      (model.requests[1]?.messages ?? [])
        .flatMap((message) => (message.role === 'tool' ? message.content : []))
        .map((part) => [part.callId, JSON.stringify(part.output)]),
    )
    const results = mapped.flatMap((event) => (event.type === 'TOOL_CALL_RESULT' ? [event] : []))
    expect(results.map((event) => event.toolCallId)).toEqual([
      'call-deny',
      'call-guide',
      'call-crash',
    ])
    for (const event of results) expect(event.content).toBe(received.get(event.toolCallId))
    expect(results.map((event) => event.content).join()).toMatch(
      /DENY-REASON.*GUIDE-FEEDBACK.*CRASH-MESSAGE/,
    )

    const decisionAt = events.findIndex(
      (event) => event.type === 'decision' && event.hook === 'afterModel',
    )
    const guided = events.flatMap((event) =>
      event.type === 'text.delta' && event.delta === 'Here is a draft.' ? [event.messageId] : [],
    )[0]
    const before = aguiEvents(events.slice(0, decisionAt), IDS)
    expect(before).toContainEqual({ type: 'TEXT_MESSAGE_END', messageId: guided })
    expect(aguiEvents(events.slice(0, decisionAt + 1), IDS).slice(before.length)).toEqual([
      { type: 'CUSTOM', name: 'lugos.discarded', value: { messageId: guided } },
    ])
    expect(
      mapped.filter((event) => 'toolCallId' in event && event.toolCallId === 'call-guided'),
    ).toEqual([])
    expect(JSON.stringify(mapped)).not.toContain(AFTER_SENTINEL)

    const { text, frames } = await served(toolRun().agent)
    expect(frames).toEqual(mapped)
    expect(text).not.toContain(AFTER_SENTINEL)
    const client = await runClient(serve(toolRun().agent), IDS)
    expect(client.result).toBe('Final.')
  })
})
