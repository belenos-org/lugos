// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT2 (ADR 0010, section 5): errors, denials, stop reasons, a resume and a recovery, as span
// statuses and attributes; every started span is ended.
import type { AgentEvent, Tool } from '@lugos/core'
import { toolError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { SpanStatusCode } from '@opentelemetry/api'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import {
  agentOver,
  collect,
  memorySavePort,
  memoryTracing,
  named,
  only,
  reply,
  tool,
} from '../support/tracing.ts'

describe('FR-OT2 outcomes as statuses', () => {
  it("FR-OT2: given traced runs with a tool returning a tool_failed error, a denied tool call, a run ending max_steps, a run ending with run.error model_incomplete, an interrupted run resumed approved and a durable run recovered from a model checkpoint, when they run, then the failed tool span has error.type tool_failed and status ERROR, the denied one lugos.tool.result denied and status UNSET, the max_steps agent span lugos.stop_reason and status UNSET, the errored run's open spans error.type model_incomplete and status ERROR, the resume a second invoke_agent span with the same lugos.run.id and the resumed call an execute_tool span with its gen_ai.tool.call.id and lugos.resumed true, the recovered run's usage before any step adds to the totals with no chat span, and no span is left open", async () => {
    const tracing = memoryTracing()
    const traced = (agent: Parameters<typeof tracedAgent>[0]) =>
      tracedAgent(agent, { tracer: tracing.tracer })

    // A failed tool and a denied tool call in one reply, then text.
    const failing = tool('fail', () => toolError('tool_failed', 'the archive is down'))
    await collect(
      traced(
        agentOver(
          fakeModel([
            reply(
              [],
              [
                { callId: 'call-fail', name: 'fail' },
                { callId: 'call-deny', name: 'lookup' },
              ],
            ),
            reply(['Done.']),
          ]),
          {
            tools: [failing, tool('lookup')],
            middleware: [
              {
                beforeTool: (_ctx, call) =>
                  call.name === 'lookup'
                    ? { kind: 'deny', reason: 'not allowed' }
                    : { kind: 'proceed' },
              },
            ],
          },
        ),
      ).run('Go'),
    )
    let spans = await tracing.spans()
    const failed = only(spans, 'execute_tool fail')
    expect(failed.attributes['error.type']).toBe('tool_failed')
    expect(failed.status).toEqual({ code: SpanStatusCode.ERROR })
    const denied = only(spans, 'execute_tool lookup')
    expect(denied.attributes['lugos.tool.result']).toBe('denied')
    expect(denied.attributes).not.toHaveProperty('error.type')
    expect(denied.status.code).toBe(SpanStatusCode.UNSET)
    tracing.reset()

    // max_steps: a status UNSET with the stop reason.
    await collect(
      traced(
        agentOver(fakeModel([reply([], [{ callId: 'call-1', name: 'lookup' }])]), {
          tools: [tool('lookup')],
          budget: { maxSteps: 1 },
        }),
      ).run('Go'),
    )
    spans = await tracing.spans()
    const capped = only(spans, 'invoke_agent reader')
    expect(capped.attributes['lugos.stop_reason']).toBe('max_steps')
    expect(capped.status.code).toBe(SpanStatusCode.UNSET)
    tracing.reset()

    // run.error model_incomplete: the open spans end with its code and status ERROR.
    const errored = await collect(
      traced(agentOver(fakeModel([reply(['Half'], [], undefined, false)]))).run('Go'),
    )
    expect(errored.at(-1)).toMatchObject({ type: 'run.error', error: { code: 'model_incomplete' } })
    spans = await tracing.spans()
    const failedRun = only(spans, 'invoke_agent reader')
    expect(failedRun.attributes['error.type']).toBe('model_incomplete')
    expect(failedRun.status).toEqual({ code: SpanStatusCode.ERROR })
    tracing.reset()

    // An interrupted run resumed approved.
    const publish: Tool = { ...tool('publish'), effect: 'write', needsApproval: true }
    const approving = (script: Parameters<typeof fakeModel>[0]) =>
      traced(agentOver(fakeModel(script), { tools: [publish] }))
    const first = await collect(
      approving([reply([], [{ callId: 'call-pub', name: 'publish' }])]).run('Publish'),
    )
    const interrupt = first.find(
      (event): event is Extract<AgentEvent, { type: 'interrupt' }> => event.type === 'interrupt',
    )
    if (interrupt === undefined) throw new Error('no interrupt')
    const second = await collect(
      approving([reply(['Published.'])]).run(undefined, {
        resume: interrupt.state,
        approvals: { [interrupt.request.requestId]: { answer: 'approved' } },
      }),
    )
    expect(second.some((event) => event.type === 'tool.call')).toBe(false)
    spans = await tracing.spans()
    const segments = named(spans, 'invoke_agent ')
    expect(segments).toHaveLength(2)
    expect(segments.map((span) => span.attributes['lugos.run.id'])).toEqual([
      interrupt.state.runId,
      interrupt.state.runId,
    ])
    const toolSpans = named(spans, 'execute_tool publish')
    expect(toolSpans).toHaveLength(2)
    const [asked, resumed] = toolSpans
    expect(asked?.attributes['lugos.interrupted']).toBe(true)
    expect(resumed?.attributes).toMatchObject({
      'gen_ai.tool.call.id': 'call-pub',
      'lugos.resumed': true,
    })
    expect(resumed?.startTime).toEqual(resumed?.endTime)
    tracing.reset()

    // A durable run recovered from a model checkpoint: its usage before any step has no chat span.
    const original = memorySavePort()
    await collect(
      agentOver(fakeModel([reply(['Draft.'])])).run('Write', { durable: original.port }),
    )
    const checkpoint = original.saves.find((save) => save.point === 'model')
    if (checkpoint === undefined || !('state' in checkpoint)) throw new Error('no model checkpoint')
    const recovered = traced(
      agentOver(fakeModel([reply(['Draft.'], [], { inputTokens: 12, outputTokens: 4 })])),
    )
    const handle = recovered.run(undefined, {
      resume: checkpoint.state,
      durable: memorySavePort().port,
    })
    const events = await collect(handle)
    expect(events.slice(1, 3).map((event) => event.type)).toEqual(['usage', 'step.started'])
    const result = await handle.result
    spans = await tracing.spans()
    expect(named(spans, 'chat ')).toHaveLength(1)
    expect(only(spans, 'chat model').attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.usage.output_tokens': 4,
    })
    expect(only(spans, 'invoke_agent reader').attributes).toMatchObject({
      'gen_ai.usage.input_tokens': result.usage.inputTokens,
      'gen_ai.usage.output_tokens': result.usage.outputTokens,
    })
    expect(result.usage.inputTokens).toBeGreaterThan(12)

    // No span is left open: every span the processor saw start was exported.
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })
})
