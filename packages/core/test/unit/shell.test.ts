// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { scriptedModel, textTurn } from '../support/scripted-model.ts'

describe('the shell', () => {
  it('uses random ids by default and hands the rest of the stream to result after a break', async () => {
    const run = defineAgent({
      name: 'a',
      model: scriptedModel([textTurn(['a', 'b'])]),
      budget: { maxSteps: 1 },
    }).run('x')
    const first: AgentEvent[] = []
    for await (const event of run) {
      first.push(event)
      break
    }
    expect(first[0]).toMatchObject({ type: 'run.started', agent: 'a' })
    expect(first[0]?.type === 'run.started' && first[0].runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(await run.result).toMatchObject({ stopReason: 'end', output: 'ab' })
  })

  it('turns a failing model call into run.error and stops reading after an error part', async () => {
    const failing: ModelPort = {
      id: 'test:failing',
      // biome-ignore lint/correctness/useYield: the model fails before its first part
      async *stream() {
        throw Object.assign(new Error('unavailable'), { name: 'ProviderError', code: '503' })
      },
    }
    const failed = await defineAgent({ name: 'a', model: failing, budget: { maxSteps: 1 } }).run(
      'x',
    ).result
    expect(failed.error).toEqual({ name: 'ProviderError', message: 'unavailable', code: '503' })

    const parts = scriptedModel([
      [
        { type: 'error', error: new Error('cut') },
        { type: 'text-delta', delta: 'late' },
      ],
    ])
    const events: AgentEvent[] = []
    for await (const event of defineAgent({ name: 'a', model: parts, budget: { maxSteps: 1 } }).run(
      'x',
    )) {
      events.push(event)
    }
    expect(events.at(-1)).toEqual({ type: 'run.error', error: { name: 'Error', message: 'cut' } })
    expect(events.some((event) => event.type === 'text.delta')).toBe(false)
  })
})
