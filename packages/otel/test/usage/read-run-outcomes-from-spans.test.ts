// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: tell failed runs and tool calls from stop reasons in your traces, across an approval
// pause, a resume and a crash recovery.
// The guide (docs/guides/otel.md, "Failure cases") prints the status of a tool error, of a run
// that fails with model_incomplete and of a max_steps run. This page asserts them, and adds denied
// tool calls, a hook that throws, interrupted and resumed runs, recovered runs and the order in
// which spans end. Each test is one scenario; `memoryTracing` is the application's provider.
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

/** The application's provider, with a processor that counts the spans that start and end. */
function memoryTracing() {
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
  return {
    tracer: provider.getTracer('support-app'),
    counts,
    /** The spans ended since the last read. */
    async finished(): Promise<ReadableSpan[]> {
      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      exporter.reset()
      return spans
    },
  }
}

/** The one span named `name`. */
function one(spans: readonly ReadableSpan[], name: string): ReadableSpan {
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

describe('read run outcomes from spans', () => {
  it('FR-OT2: given a reply with a tool call that returns a tool_failed error and a tool call a middleware denies, when the traced run ends, then the failed tool span has error.type tool_failed and status ERROR, the denied one lugos.tool.result denied, no error.type and status UNSET, and the other spans stay UNSET', async () => {
    const tracing = memoryTracing()
    const broken: Tool = {
      ...lookup,
      name: 'archive',
      execute: () => toolError('tool_failed', 'the archive is down'),
    }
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
    await tracedAgent(guarded, { tracer: tracing.tracer }).run('Go').result
    const spans = await tracing.finished()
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
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })

  it('given a run that reaches its step budget, when it ends max_steps, then the agent span has lugos.stop_reason max_steps and status UNSET: a stop reason is a value, not an error', async () => {
    const tracing = memoryTracing()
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
    await tracedAgent(looping, { tracer: tracing.tracer }).run('Go').result
    const capped = one(await tracing.finished(), 'invoke_agent support')
    expect(capped.attributes['lugos.stop_reason']).toBe('max_steps')
    expect(capped.status.code).toBe(SpanStatusCode.UNSET)
  })

  it('given a model stream cut before its finish, and an afterTool hook that throws, when each run ends with run.error, then every span still open ends with status ERROR and error.type set to the error code, else to its name', async () => {
    const tracing = memoryTracing()

    // A stream without `finish`: the run fails with the code model_incomplete.
    const cut = defineAgent({
      name: 'support',
      model: fakeModel([[{ type: 'text-delta', delta: 'Half' }]]),
      budget: { maxSteps: 2 },
    })
    const cutResult = await tracedAgent(cut, { tracer: tracing.tracer }).run('Go').result
    expect(cutResult.error?.code).toBe('model_incomplete')
    const errored = one(await tracing.finished(), 'invoke_agent support')
    expect(errored.attributes['error.type']).toBe('model_incomplete')
    expect(errored.status).toEqual({ code: SpanStatusCode.ERROR })

    // A hook that throws while the tool span is open: the error has no code, so its name is used.
    const hooked = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [lookup],
      middleware: [
        {
          afterTool: () => {
            throw new Error('the audit hook is broken')
          },
        },
      ],
      budget: { maxSteps: 4 },
    })
    const hookedResult = await tracedAgent(hooked, { tracer: tracing.tracer }).run('Go').result
    expect(hookedResult.error).toBeDefined()
    const spans = await tracing.finished()
    for (const name of ['execute_tool lookup', 'invoke_agent support']) {
      expect(one(spans, name).attributes['error.type']).toBe('Error')
      expect(one(spans, name).status).toEqual({ code: SpanStatusCode.ERROR })
    }
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('audit hook')
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })

  it("given a tool call that needs approval, and a durable run that crashed after its model call, when the first run pauses and a second run resumes it approved, and a traced run recovers the other from its model checkpoint, then the paused tool span has lugos.interrupted and the agent span, ended last, lugos.stop_reason interrupted; the resumed run has the same lugos.run.id and its tool call an execute_tool span with the same gen_ai.tool.call.id and lugos.resumed true; the recovered model call's usage counts in the agent span's totals, with no chat span of its own", async () => {
    const tracing = memoryTracing()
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
        { tracer: tracing.tracer },
      )
    let paused: { state: SerializedRunState; requestId: string } | undefined
    for await (const event of publisher('call').run('Publish the draft')) {
      if (event.type === 'interrupt')
        paused = { state: event.state, requestId: event.request.requestId }
    }
    if (paused === undefined) throw new Error('the run did not pause')
    let spans = await tracing.finished()
    const waiting = one(spans, 'execute_tool publish')
    expect(waiting.attributes['lugos.interrupted']).toBe(true)
    expect(waiting.attributes['lugos.stop_reason']).toBeUndefined() // only the agent span has it
    expect(one(spans, 'invoke_agent support').attributes['lugos.stop_reason']).toBe('interrupted')
    expect(spans.at(-1)?.name).toBe('invoke_agent support') // children end first

    await publisher('answer').run(undefined, {
      resume: paused.state,
      approvals: { [paused.requestId]: { answer: 'approved' } },
    }).result
    spans = await tracing.finished()
    expect(one(spans, 'invoke_agent support').attributes['lugos.run.id']).toBe(paused.state.runId)
    expect(one(spans, 'execute_tool publish').attributes).toMatchObject({
      'gen_ai.tool.call.id': 'call-pub',
      'lugos.resumed': true,
    })

    // A durable run recovered from its model checkpoint: the recovered model call's usage counts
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
    const recovered = await tracedAgent(writer(12), { tracer: tracing.tracer }).run(undefined, {
      resume: checkpoint.state,
      durable: savePort(),
    }).result
    spans = await tracing.finished()
    expect(spans.filter((span) => span.name.startsWith('chat '))).toHaveLength(1)
    expect(one(spans, 'chat model').attributes['gen_ai.usage.input_tokens']).toBe(12)
    expect(recovered.usage.inputTokens).toBeGreaterThan(12)
    expect(one(spans, 'invoke_agent support').attributes['gen_ai.usage.input_tokens']).toBe(
      recovered.usage.inputTokens,
    )
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })

  it("given a run of a conversation paused for approval, when a second run resumes it from its state alone, then the spans of both runs have the conversation's gen_ai.conversation.id", async () => {
    const tracing = memoryTracing()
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
      { tracer: tracing.tracer },
    )

    let paused: { state: SerializedRunState; requestId: string } | undefined
    for await (const event of support.run('Publish the draft', {
      conversation: { store, id: 'conv-42' },
    })) {
      if (event.type === 'interrupt')
        paused = { state: event.state, requestId: event.request.requestId }
    }
    if (paused === undefined) throw new Error('the run did not pause')
    const first = await tracing.finished()
    expect(first.length).toBeGreaterThan(0)
    for (const span of first) expect(span.attributes['gen_ai.conversation.id']).toBe('conv-42')

    // The resume passes the store only: the conversation id comes from the saved state.
    await support.run(undefined, {
      resume: paused.state,
      approvals: { [paused.requestId]: { answer: 'approved' } },
      conversation: { store },
    }).result
    const resumed = await tracing.finished()
    expect(resumed.length).toBeGreaterThan(0)
    for (const span of resumed) expect(span.attributes['gen_ai.conversation.id']).toBe('conv-42')
  })
})
