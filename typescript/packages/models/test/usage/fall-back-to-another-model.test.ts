// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep answering when your model provider is overloaded, by falling back to another model.
// Guide: docs/guides/models.md, "A complete program" and "Failure cases".
import { defineAgent, LugosConfigError, type ModelPort, type ModelStreamPart } from '@lugos/core'
import { type FallbackOptions, fallbackModel } from '@lugos/models'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** A failure as a provider adapter reports it: `retryable` says a later attempt may succeed. */
function providerFailure(message: string, retryable: boolean): ModelStreamPart {
  return { type: 'error', error: Object.assign(new Error(message), { retryable }) }
}

const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Your order has shipped.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 40, outputTokens: 6 },
  },
]

describe('fall back to another model', () => {
  it('given a primary model that answers overloaded before its first part, when an agent runs on fallbackModel([primary, backup]), then the backup answers, onFallBack names the primary, and the run still reports the primary id', async () => {
    const primary = fakeModel([[providerFailure('overloaded', true)]], { id: 'main:large' })
    const backup = fakeModel([answer], { id: 'backup:small' })
    const switches: string[] = []
    const model = fallbackModel([primary, backup], {
      onFallBack: (error, failed) => switches.push(`${failed.id}: ${String(error)}`),
    })
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 2 } })

    const run = agent.run('Where is my order?')
    const started: (string | undefined)[] = []
    for await (const event of run) if (event.type === 'run.started') started.push(event.model)
    const result = await run.result

    expect(result.output).toBe('Your order has shipped.')
    expect(switches).toEqual(['main:large: Error: overloaded'])
    // The id is the first port's, so traces and per-run checks stay stable; onFallBack is how
    // the application learns which model answered.
    expect(model.id).toBe('main:large')
    expect(started).toEqual(['main:large'])
    // The failed attempt reported no usage: the run is charged for the backup's reply only.
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 6 })
  })

  it('given a permanent failure (retryable: false, such as invalid credentials), when the agent runs, then it does not fall back by default and the run ends with the error; a shouldFallBack of your own can choose otherwise', async () => {
    const unauthorized = providerFailure('unauthorized', false)
    const byDefault = fallbackModel([
      fakeModel([[unauthorized]], { id: 'main:large' }),
      fakeModel([answer], { id: 'backup:small' }),
    ])
    const failed = await defineAgent({
      name: 'support',
      model: byDefault,
      budget: { maxSteps: 1 },
    }).run('Where is my order?').result
    expect(failed.output).toBeUndefined()
    expect(failed.error).toMatchObject({ message: 'unauthorized' })

    const always: FallbackOptions = { shouldFallBack: () => true }
    const anyFailure = fallbackModel(
      [
        fakeModel([[unauthorized]], { id: 'main:large' }),
        fakeModel([answer], { id: 'backup:small' }),
      ],
      always,
    )
    const answered = await defineAgent({
      name: 'support',
      model: anyFailure,
      budget: { maxSteps: 1 },
    }).run('Where is my order?').result
    expect(answered.output).toBe('Your order has shipped.')
  })

  it('given no port, when fallbackModel is built, then it throws LugosConfigError; its options are typed', () => {
    expect(() => fallbackModel([])).toThrow(LugosConfigError)
    expectTypeOf<FallbackOptions['shouldFallBack']>().toEqualTypeOf<
      ((error: unknown) => boolean) | undefined
    >()
    expectTypeOf<FallbackOptions['onFallBack']>().toEqualTypeOf<
      ((error: unknown, port: ModelPort) => void) | undefined
    >()
    expectTypeOf(fallbackModel).returns.toEqualTypeOf<ModelPort>()
  })
})
