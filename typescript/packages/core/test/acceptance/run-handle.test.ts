// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, RunHandle } from '../../src/index.ts'
import { defineAgent, LugosError } from '../../src/index.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

const newRun = () =>
  defineAgent({
    name: 'echo',
    model: scriptedModel([textTurn(['ok'])]),
    budget: { maxSteps: 1 },
    clock: fixedClock(),
    ids: sequentialIds(),
  }).run('ping')

async function collect(run: RunHandle): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const consumed = { name: 'LugosError', code: 'run_consumed' }

describe('the run handle', () => {
  it('FR-C3: given a run handle, when only result is awaited, it is iterated twice, or it is iterated after result drained it, then result resolves without iteration and the second and the late iteration throw', async () => {
    const awaited = newRun()
    const result = await awaited.result
    expect(result).toMatchObject({ stopReason: 'end', output: 'ok' })

    const twice = newRun()
    expect(await collect(twice)).toHaveLength(5)
    await expect(collect(twice)).rejects.toMatchObject(consumed)
    expect((await twice.result).output).toBe('ok')

    const late = newRun()
    await late.result
    const error = await collect(late).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LugosError)
    expect(error).toMatchObject(consumed)
  })
})
