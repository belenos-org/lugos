// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: find, in your traces, the model call that made a run fail.
// A run fails with run.error; when the model call itself failed (a stream cut before its finish,
// or a provider error), its `chat` span ends with status ERROR and the same error.type as the
// agent span, so a trace viewer shows which step failed. A run that fails after a complete reply
// (an output the schema refuses, say) leaves the chat span UNSET. `InMemorySpanExporter` stands
// for the application's exporter.
import { defineAgent, LugosError } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { SpanStatusCode } from '@opentelemetry/api'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

/** The spans of one traced run of `agent`, once it ended. */
async function spansOf(agent: Parameters<typeof tracedAgent>[0]): Promise<ReadableSpan[]> {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  await tracedAgent(agent, { tracer: provider.getTracer('support-app') }).run('Go').result
  await provider.forceFlush()
  return exporter.getFinishedSpans()
}

/** The status and error.type of the span named `name`. */
function outcome(spans: readonly ReadableSpan[], name: string) {
  const span = spans.find((each) => each.name === name)
  return { status: span?.status.code, error: span?.attributes['error.type'] }
}

const failed = (error: string) => ({ status: SpanStatusCode.ERROR, error })

describe('find the failed model call in spans', () => {
  it('given a model stream cut before its finish, and a model call that fails with a provider error, when each traced run ends with run.error, then the chat span of the failed model call ends with status ERROR and the error code as error.type, as the agent span does', async () => {
    const cut = defineAgent({
      name: 'support',
      model: fakeModel([[{ type: 'text-delta', delta: 'Half' }]]),
      budget: { maxSteps: 2 },
    })
    const cutSpans = await spansOf(cut)
    expect(outcome(cutSpans, 'chat model')).toEqual(failed('model_incomplete'))
    expect(outcome(cutSpans, 'invoke_agent support')).toEqual(failed('model_incomplete'))

    const down = defineAgent({
      name: 'support',
      model: fakeModel([
        [{ type: 'error', error: new LugosError('provider_unavailable', 'the provider is down') }],
      ]),
      budget: { maxSteps: 2 },
    })
    const downSpans = await spansOf(down)
    expect(outcome(downSpans, 'chat model')).toEqual(failed('provider_unavailable'))
    expect(outcome(downSpans, 'invoke_agent support')).toEqual(failed('provider_unavailable'))
  })
})
