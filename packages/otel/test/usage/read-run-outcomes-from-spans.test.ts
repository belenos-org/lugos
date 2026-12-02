// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: tell failed runs and tool calls from stop reasons in your traces, across an approval
// pause, a resume and a crash recovery.
// The guide (docs/guides/otel.md, "Failure cases") prints the status of a tool error, of a run
// that fails with model_incomplete and of a max_steps run. This page asserts them, and adds denied
// tool calls, interrupted and resumed runs, recovered runs and the order in which spans end.
import {
  defineAgent,
  type Save,
  type SavePort,
  type SerializedRunState,
  type Tool,
  toolError,
} from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel, memoryConversationStore } from '@lugos/testing'
import { SpanStatusCode } from '@opentelemetry/api'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  type SpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

describe('read run outcomes from spans', () => {
  it("FR-OT2: given traced runs with a tool returning a tool_failed error, a denied tool call, a run ending max_steps, a run ending with run.error model_incomplete, an interrupted run resumed approved and a durable run recovered from a model checkpoint, when they run, then the failed tool span has error.type tool_failed and status ERROR, the denied one lugos.tool.result denied and status UNSET, the max_steps agent span lugos.stop_reason and status UNSET, the errored run's open spans error.type model_incomplete and status ERROR, the resume a second invoke_agent span with the same lugos.run.id and the resumed call an execute_tool span with its gen_ai.tool.call.id and lugos.resumed true, the recovered run's usage before any step adds to the totals with no chat span, and no span is left open", async () => {
    // The application's provider, with a processor that counts the spans that start and end.
    const exporter = new InMemorySpanExporter()
    const simple = new SimpleSpanProcessor({ exporter })
    const counts = { started: 0, ended: 0 }
    const counting: SpanProcessor = {
      onStart: (span, parent) => {
        counts.started += 1
        simple.onStart(span, parent)
      },
      onEnd: (span) => {
        counts.ended += 1
        simple.onEnd(span)
      },
      forceFlush: () => simple.forceFlush(),
      shutdown: () => simple.shutdown(),
    }
    const provider = new TracerProvider({ spanProcessors: [counting] })
    const tracer = provider.getTracer('support-app')
    const finished = async (): Promise<ReadableSpan[]> => {
      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      exporter.reset()
      return spans
    }
    const one = (spans: readonly ReadableSpan[], name: string): ReadableSpan => {
      const found = spans.filter((span) => span.name === name)
      if (found.length !== 1 || found[0] === undefined)
        throw new Error(`${found.length} spans named ${name}`)
      return found[0]
    }
    const lookup: Tool = {
      name: 'lookup',
      description: 'Look up an order.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => ({ status: 'shipped' }),
    }
    const broken: Tool = {
      ...lookup,
      name: 'archive',
      execute: () => toolError('tool_failed', 'the archive is down'),
    }

    // 1. A tool error and a denied tool call in one reply: only the error is ERROR.
    const guarded = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'call-fail', name: 'archive', input: '{}' },
          { type: 'tool-call', callId: 'call-deny', name: 'lookup', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'Done.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [broken, lookup],
      middleware: [
        {
          beforeTool: (_ctx, call) =>
            call.name === 'lookup' ? { kind: 'deny', reason: 'not allowed' } : { kind: 'proceed' },
        },
      ],
      budget: { maxSteps: 4 },
    })
    await tracedAgent(guarded, { tracer }).run('Go').result
    let spans = await finished()
    const failed = one(spans, 'execute_tool archive')
    expect(failed.attributes['error.type']).toBe('tool_failed') // the code, never the message
    expect(failed.status).toEqual({ code: SpanStatusCode.ERROR })
    const denied = one(spans, 'execute_tool lookup')
    expect(denied.attributes['lugos.tool.result']).toBe('denied')
    expect(denied.attributes['error.type']).toBeUndefined()
    expect(denied.status.code).toBe(SpanStatusCode.UNSET)
    for (const name of ['invoke_agent support', 'chat model']) {
      for (const span of spans.filter((each) => each.name === name))
        expect(span.status.code).toBe(SpanStatusCode.UNSET)
    }

    // 2. A stop reason is a value, not an error: max_steps leaves the status UNSET.
    const looping = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [lookup],
      budget: { maxSteps: 1 },
    })
    await tracedAgent(looping, { tracer }).run('Go').result
    const capped = one(await finished(), 'invoke_agent support')
    expect(capped.attributes['lugos.stop_reason']).toBe('max_steps')
    expect(capped.status.code).toBe(SpanStatusCode.UNSET)

    // 3. run.error: every span still open ends ERROR with the error's code (else its name).
    const cut = defineAgent({
      name: 'support',
      model: fakeModel([[{ type: 'text-delta', delta: 'Half' }]]), // a stream without `finish`
      budget: { maxSteps: 2 },
    })
    const cutResult = await tracedAgent(cut, { tracer }).run('Go').result
    expect(cutResult.error?.code).toBe('model_incomplete')
    spans = await finished()
    const errored = one(spans, 'invoke_agent support')
    expect(errored.attributes['error.type']).toBe('model_incomplete')
    expect(errored.status).toEqual({ code: SpanStatusCode.ERROR })

    // 4. A tool call that needs approval: the run pauses, then a second run resumes it.
    const publish: Tool = { ...lookup, name: 'publish', effect: 'write', needsApproval: true }
    const publisher = (reply: 'call' | 'answer') =>
      tracedAgent(
        defineAgent({
          name: 'support',
          model: fakeModel([
            reply === 'call'
              ? [
                  { type: 'tool-call', callId: 'call-pub', name: 'publish', input: '{}' },
                  { type: 'finish', finishReason: { unified: 'tool-calls' } },
                ]
              : [
                  { type: 'text-delta', delta: 'Published.' },
                  { type: 'finish', finishReason: { unified: 'stop' } },
                ],
          ]),
          tools: [publish],
          budget: { maxSteps: 4 },
        }),
        { tracer },
      )
    let paused: { state: SerializedRunState; requestId: string } | undefined
    for await (const event of publisher('call').run('Publish the draft')) {
      if (event.type === 'interrupt')
        paused = { state: event.state, requestId: event.request.requestId }
    }
    if (paused === undefined) throw new Error('the run did not pause')
    spans = await finished()
    const waiting = one(spans, 'execute_tool publish')
    expect(waiting.attributes['lugos.interrupted']).toBe(true)
    expect(waiting.attributes['lugos.stop_reason']).toBeUndefined() // only the agent span has it
    expect(one(spans, 'invoke_agent support').attributes['lugos.stop_reason']).toBe('interrupted')
    expect(spans.at(-1)?.name).toBe('invoke_agent support')

    await publisher('answer').run(undefined, {
      resume: paused.state,
      approvals: { [paused.requestId]: { answer: 'approved' } },
    }).result
    spans = await finished()
    expect(one(spans, 'invoke_agent support').attributes['lugos.run.id']).toBe(paused.state.runId)
    expect(one(spans, 'execute_tool publish').attributes).toMatchObject({
      'gen_ai.tool.call.id': 'call-pub',
      'lugos.resumed': true,
    })

    // 5. A durable run recovered from its model checkpoint: the recovered model call's usage counts
    // in the run's totals, with no chat span of its own.
    const saves: Save[] = []
    const savePort = (): SavePort => ({
      journal: [],
      save: (save) => {
        saves.push(save)
        return Promise.resolve({ kind: 'ok' })
      },
    })
    const writer = (inputTokens: number) =>
      defineAgent({
        name: 'support',
        model: fakeModel([
          [
            { type: 'text-delta', delta: 'Draft.' },
            {
              type: 'finish',
              finishReason: { unified: 'stop' },
              usage: { inputTokens, outputTokens: 4 },
            },
          ],
        ]),
        budget: { maxSteps: 2 },
      })
    await writer(30).run('Write', { durable: savePort() }).result // the run that crashed, untraced
    const checkpoint = saves.find((save) => save.point === 'model')
    if (checkpoint === undefined || !('state' in checkpoint)) throw new Error('no model checkpoint')
    const recovered = await tracedAgent(writer(12), { tracer }).run(undefined, {
      resume: checkpoint.state,
      durable: savePort(),
    }).result
    spans = await finished()
    expect(spans.filter((span) => span.name.startsWith('chat '))).toHaveLength(1)
    expect(one(spans, 'chat model').attributes['gen_ai.usage.input_tokens']).toBe(12)
    expect(recovered.usage.inputTokens).toBeGreaterThan(12)
    expect(one(spans, 'invoke_agent support').attributes['gen_ai.usage.input_tokens']).toBe(
      recovered.usage.inputTokens,
    )

    // No span was left open.
    expect(counts.started).toBe(counts.ended)
  })

  it("given a run of a conversation paused for approval, when a second run resumes it from its state alone, then the resumed run's spans keep the conversation's gen_ai.conversation.id", async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const tracer = provider.getTracer('support-app')
    const store = memoryConversationStore()
    const publish: Tool = {
      name: 'publish',
      description: 'Publish the draft.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: () => ({ published: true }),
    }
    const support = tracedAgent(
      defineAgent({
        name: 'support',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-pub', name: 'publish', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          [
            { type: 'text-delta', delta: 'Published.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: [publish],
        budget: { maxSteps: 4 },
      }),
      { tracer },
    )

    let paused: { state: SerializedRunState; requestId: string } | undefined
    for await (const event of support.run('Publish the draft', {
      conversation: { store, id: 'conv-42' },
    })) {
      if (event.type === 'interrupt')
        paused = { state: event.state, requestId: event.request.requestId }
    }
    if (paused === undefined) throw new Error('the run did not pause')
    exporter.reset()

    // The resume passes the store only: the conversation id comes from the saved state.
    await support.run(undefined, {
      resume: paused.state,
      approvals: { [paused.requestId]: { answer: 'approved' } },
      conversation: { store },
    }).result
    await provider.forceFlush()
    const spans = exporter.getFinishedSpans()
    expect(spans.length).toBeGreaterThan(0)
    for (const span of spans) expect(span.attributes['gen_ai.conversation.id']).toBe('conv-42')
  })
})
