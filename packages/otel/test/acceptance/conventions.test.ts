// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT1 (ADR 0010, section 5): the spans of a traced run follow the vendored conventions
// fixture of `semantic-conventions-genai` v0.1.0, exported by the official SDK.
import type { AgentEvent } from '@lugos/core'
import { fakeModel, fixedClock, memoryConversationStore } from '@lugos/testing'
import { ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { GEN_AI_SEMCONV, tracedAgent } from '../../src/index.ts'
import {
  CHAT,
  type ConventionSpan,
  EXECUTE_TOOL,
  INVOKE_AGENT,
  SOURCE,
} from '../support/conventions.ts'
import {
  agentOver,
  collect,
  hr,
  memoryTracing,
  named,
  only,
  reply,
  tool,
} from '../support/tracing.ts'

const START = 1_764_662_400_123
const STEP = 250

/** Asserts the fixture's marks on `span`, whose set attributes must equal `values`. */
function follows(span: ReadableSpan, convention: ConventionSpan, values: Record<string, unknown>) {
  expect(span.kind).toBe(convention.kind.value === 'CLIENT' ? SpanKind.CLIENT : SpanKind.INTERNAL)
  for (const attribute of convention.attributes) {
    if (attribute.lugos === 'set') {
      expect(span.attributes[attribute.name], `${span.name} ${attribute.name}`).toEqual(
        values[attribute.name],
      )
    } else {
      // Indexed, not toHaveProperty: Bun's runner reads a dotted name there as a path.
      expect(span.attributes[attribute.name], `${span.name} ${attribute.name}`).toBeUndefined()
    }
  }
}

describe('FR-OT1 spans follow the pinned conventions', () => {
  it("FR-OT1: given the vendored fixture of semantic-conventions-genai v0.1.0 and tracedAgent(agent, { tracer, clock }) with a model prov:mod, a conversation, a script whose step 1 calls a tool and whose step 2 ends with text, when it runs, then the exported spans are invoke_agent, two chat mod and one execute_tool with the fixture's kinds, the chat and tool spans children of the agent span, each holding the fixture's required and set attributes with the run's values and none it omits, the agent span lugos.run.id, times equal to the clock's readings as HrTime, GEN_AI_SEMCONV 'v0.1.0', a model id without ':' giving both attributes the whole id, and the agent span parented by the parent option's span or a root without it", async () => {
    expect(GEN_AI_SEMCONV).toBe('v0.1.0')
    expect(SOURCE.tag).toBe(GEN_AI_SEMCONV)

    const tracing = memoryTracing()
    const model = fakeModel(
      [
        reply([], [{ callId: 'call-1', name: 'lookup', input: '{"q":"x"}' }], {
          inputTokens: 11,
          outputTokens: 3,
        }),
        reply(['Found ', 'it.'], [], { inputTokens: 20, outputTokens: 7 }),
      ],
      { id: 'prov:mod' },
    )
    const agent = tracedAgent(agentOver(model, { tools: [tool('lookup')] }), {
      tracer: tracing.tracer,
      clock: fixedClock(START, STEP),
      prompt: { name: 'finder', version: '3' },
    })
    const events = await collect(
      agent.run('Find it.', { conversation: { store: memoryConversationStore(), id: 'conv-1' } }),
    )
    // The traced agent reads its clock once per event it observes.
    const at = (type: AgentEvent['type'], nth = 0) => {
      const index = events.flatMap((event, i) => (event.type === type ? [i] : []))[nth]
      if (index === undefined) throw new Error(`no ${type} #${nth}`)
      return hr(START + index * STEP)
    }
    const started = events[0]
    if (started?.type !== 'run.started') throw new Error('no run.started')

    const spans = await tracing.spans()
    expect(spans.map((span) => span.name).sort()).toEqual([
      'chat mod',
      'chat mod',
      'execute_tool lookup',
      'invoke_agent reader',
    ])
    const root = only(spans, 'invoke_agent reader')
    const chats = named(spans, 'chat ')
    const toolSpan = only(spans, 'execute_tool lookup')
    const rootId = root.spanContext().spanId
    expect(root.parentSpanContext).toBeUndefined()
    for (const child of [...chats, toolSpan]) {
      expect(child.parentSpanContext?.spanId).toBe(rootId)
      expect(child.spanContext().traceId).toBe(root.spanContext().traceId)
    }

    const shared = { 'gen_ai.agent.name': 'reader', 'gen_ai.conversation.id': 'conv-1' }
    follows(root, INVOKE_AGENT, { ...shared, 'gen_ai.operation.name': 'invoke_agent' })
    expect(root.attributes).toMatchObject({
      'lugos.run.id': started.runId,
      'gen_ai.request.model': 'mod',
      'gen_ai.usage.input_tokens': 31,
      'gen_ai.usage.output_tokens': 10,
    })
    const chatValues = {
      ...shared,
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'prov',
      'gen_ai.request.model': 'mod',
      'gen_ai.request.stream': true,
      'gen_ai.prompt.name': 'finder',
      'gen_ai.prompt.version': '3',
    }
    const [chat1, chat2] = [...chats].sort(
      (a, b) => Number(a.attributes['lugos.step']) - Number(b.attributes['lugos.step']),
    )
    if (chat1 === undefined || chat2 === undefined) throw new Error('two chat spans expected')
    for (const chat of [chat1, chat2]) {
      follows(chat, CHAT, chatValues)
      expect(chat.attributes['gen_ai.agent.name']).toBe('reader')
    }
    expect(chat1.attributes).toMatchObject({
      'lugos.step': 1,
      'gen_ai.usage.input_tokens': 11,
      'gen_ai.usage.output_tokens': 3,
    })
    expect(chat2.attributes).toMatchObject({
      'lugos.step': 2,
      'gen_ai.usage.input_tokens': 20,
      'gen_ai.usage.output_tokens': 7,
      'gen_ai.response.time_to_first_chunk': STEP / 1000,
    })
    follows(toolSpan, EXECUTE_TOOL, {
      ...shared,
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'lookup',
      'gen_ai.tool.call.id': 'call-1',
    })
    expect(toolSpan.attributes['gen_ai.tool.type']).toBe('function')

    expect([root.startTime, root.endTime]).toEqual([at('run.started'), at('run.finished')])
    expect([chat1.startTime, chat1.endTime]).toEqual([at('step.started'), at('usage')])
    expect([toolSpan.startTime, toolSpan.endTime]).toEqual([at('tool.call'), at('tool.result')])
    expect([chat2.startTime, chat2.endTime]).toEqual([at('step.started', 1), at('usage', 1)])

    // A model id without ':' gives both attributes the whole id.
    const local = memoryTracing()
    const plain = tracedAgent(agentOver(fakeModel([reply(['Hi.'])], { id: 'local' })), {
      tracer: local.tracer,
    })
    await collect(plain.run('Hello'))
    const localChat = only(await local.spans(), 'chat local')
    expect(localChat.attributes).toMatchObject({
      'gen_ai.provider.name': 'local',
      'gen_ai.request.model': 'local',
    })

    // The parent option: the agent span is a child of the span its context holds.
    const nested = memoryTracing()
    const parentSpan = nested.tracer.startSpan('P', {}, ROOT_CONTEXT)
    const child = tracedAgent(agentOver(fakeModel([reply(['Hi.'])], { id: 'prov:mod' })), {
      tracer: nested.tracer,
      parent: trace.setSpan(ROOT_CONTEXT, parentSpan),
    })
    await collect(child.run('Hello'))
    parentSpan.end()
    const nestedRoot = only(await nested.spans(), 'invoke_agent reader')
    expect(nestedRoot.parentSpanContext?.spanId).toBe(parentSpan.spanContext().spanId)
    expect(nestedRoot.spanContext().traceId).toBe(parentSpan.spanContext().traceId)
  })
})
