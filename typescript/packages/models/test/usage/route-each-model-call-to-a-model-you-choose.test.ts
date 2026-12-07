// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: send each model call to the model your own policy chooses, for example a small model for
// short requests and a large one for long ones.
// Guide: docs/guides/models.md, "The steps" (routing) and "Failure cases".
import { defineAgent, type ModelRequest, requestByteLength } from '@lugos/core'
import { routedModel } from '@lugos/models'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const reply = (text: string) => [
  { type: 'text-delta', delta: text } as const,
  { type: 'finish', finishReason: { unified: 'stop' } } as const,
]

describe('route each model call to a model you choose', () => {
  it('given a choose that picks a model by the size of the request, when two runs ask a short and a long question, then each model call goes to the chosen model and the run reports the router id', async () => {
    const small = fakeModel([reply('Short answer.')], { id: 'host:small' })
    const large = fakeModel([reply('Long answer.')], { id: 'host:large' })
    // The policy is the application's: here, requests above 2,000 bytes go to the large model.
    const choose = (request: ModelRequest) => (requestByteLength(request) > 2000 ? large : small)
    const model = routedModel(choose, { id: 'router:support' })
    const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })

    const short = await agent.run('Hi').result
    const long = await agent.run(`Summarise: ${'lorem ipsum '.repeat(300)}`).result

    expect(short.output).toBe('Short answer.')
    expect(long.output).toBe('Long answer.')
    expect(small.requests).toHaveLength(1)
    expect(large.requests).toHaveLength(1)
    expect(model.id).toBe('router:support')
  })

  it('given a choose that throws because no model fits, when the agent runs, then no model is called and the run ends with that error', async () => {
    const small = fakeModel([reply('Short answer.')], { id: 'host:small' })
    const model = routedModel(
      () => {
        throw new Error('no model for this tenant')
      },
      { id: 'router:support' },
    )
    const result = await defineAgent({ name: 'support', model, budget: { maxSteps: 1 } }).run('Hi')
      .result

    expect(result.output).toBeUndefined()
    expect(result.error).toMatchObject({ message: 'no model for this tenant' })
    expect(small.requests).toEqual([])
  })
})
