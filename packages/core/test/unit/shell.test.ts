// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ModelPort, Tool } from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import { deferred, scriptedModel, textTurn, toolTurn } from '../support/scripted-model.ts'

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

  it('runs at most 4 tool calls at a time by default, and sends undefined back as null', async () => {
    const fourRunning = deferred()
    let running = 0
    let most = 0
    const wait: Tool = {
      name: 'wait',
      description: 'Waits.',
      inputSchema: {},
      effect: 'read',
      async execute() {
        most = Math.max(most, ++running)
        if (running === 4) fourRunning.resolve()
        await fourRunning.promise
        running -= 1
        return undefined
      },
    }
    const calls = ['1', '2', '3', '4', '5'].map((id) => [id, 'wait', '{}'] as const)
    const model = scriptedModel([toolTurn(calls), textTurn(['ok'])])
    const result = await defineAgent({
      name: 'a',
      model,
      tools: [wait],
      budget: { maxSteps: 2 },
    }).run('x').result

    expect(most).toBe(4)
    expect(result.stopReason).toBe('end')
    expect(model.requests[1]?.messages.at(-1)?.content).toHaveLength(5)
    expect(model.requests[1]?.messages.at(-1)?.content[4]).toMatchObject({
      kind: 'value',
      output: null,
    })
  })

  it('rejects a maxParallelTools that is not a positive integer', () => {
    const model = scriptedModel([])
    for (const maxParallelTools of [0, 1.5]) {
      expect(() =>
        defineAgent({ name: 'a', model, maxParallelTools, budget: { maxSteps: 1 } }),
      ).toThrow(LugosConfigError)
    }
  })
})
