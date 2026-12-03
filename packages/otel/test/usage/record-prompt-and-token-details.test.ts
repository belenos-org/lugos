// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: see which prompt version answered, and how many tokens came from the provider's cache.
// This page traces a run with the prompt's name and version, and a model that reports cached and
// reasoning tokens. It shows which spans carry them, that a zero count is not recorded, and that
// the agent span keeps only the run's two totals.
import { defineAgent } from '@lugos/core'
import { type TraceOptions, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

describe('record the prompt and token details', () => {
  it('given a traced agent with the prompt it runs and a model that reports cached and reasoning tokens, when a run is traced, then each chat span names the prompt and carries the non-zero detail counts, and the agent span only the totals', async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const agent = defineAgent({
      name: 'triage',
      model: fakeModel(
        [
          [
            { type: 'text-delta', delta: 'Billing.' },
            {
              type: 'finish',
              finishReason: { unified: 'stop' },
              // As a provider adapter reports them: each detail is a part of a total.
              usage: {
                inputTokens: 1200,
                outputTokens: 40,
                cachedInputTokens: 1024,
                cacheWriteInputTokens: 0,
                reasoningTokens: 32,
              },
            },
          ],
        ],
        { id: 'local:small-model' },
      ),
      budget: { maxSteps: 2 },
    })
    // The name and version of the system prompt this agent was built with, such as a resolved
    // prompt of a prompt source. Only these two are recorded: never the prompt's text.
    const prompt = { name: 'triage', version: '7' }
    const traced = tracedAgent(agent, { tracer: provider.getTracer('support-app'), prompt })
    await traced.run('My invoice is wrong.').result
    await provider.forceFlush()

    const spans = exporter.getFinishedSpans()
    const chat = spans.find((span) => span.name === 'chat small-model')
    const run = spans.find((span) => span.name === 'invoke_agent triage')
    expect(chat?.attributes).toMatchObject({
      'gen_ai.prompt.name': 'triage',
      'gen_ai.prompt.version': '7',
      'gen_ai.usage.input_tokens': 1200,
      'gen_ai.usage.output_tokens': 40,
      'gen_ai.usage.cache_read.input_tokens': 1024,
      'gen_ai.usage.reasoning.output_tokens': 32,
    })
    // A zero count is not recorded, as the conventions recommend.
    expect(chat?.attributes['gen_ai.usage.cache_write.input_tokens']).toBeUndefined()
    // The prompt is the model call's: the agent span has neither it nor the detail counts.
    expect(run?.attributes['gen_ai.prompt.name']).toBeUndefined()
    expect(run?.attributes['gen_ai.usage.cache_read.input_tokens']).toBeUndefined()
    expect(run?.attributes['gen_ai.usage.input_tokens']).toBe(1200)

    // The most common mistake: a prompt without a version, which the span cannot name.
    // @ts-expect-error: a prompt needs both its name and its version
    const _unversioned: TraceOptions['prompt'] = { name: 'triage' }
  })
})
