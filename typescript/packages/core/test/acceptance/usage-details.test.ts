// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Middleware,
  ReportedUsage,
  SerializedRunState,
  Tool,
  Usage,
} from '../../src/index.ts'
import { addUsage, defineAgent } from '../../src/index.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })
const look: Tool = {
  name: 'look',
  description: 'Looks.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => 'seen',
}
const send: Tool = { ...look, name: 'send', effect: 'external', needsApproval: true }

/** A reply that calls `name` and reports the given usage. */
const toolTurn = (name: string, usage: ReportedUsage) => [
  { type: 'tool-call' as const, callId: 'c1', name, input: '{}' },
  { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const }, usage },
]

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const usageOf = (events: readonly AgentEvent[]): Usage[] =>
  events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))

const detailKeys = (usage: Usage) =>
  Object.keys(usage).filter((key) => key !== 'inputTokens' && key !== 'outputTokens')

/**
 * A run state serialized by the core at 5769429, before the detail fields existed: a run
 * interrupted for the approval of `send`, after one model call charged 10 input and 5 output tokens.
 */
const stateBeforeDetails =
  '{"version":1,"runId":"id-1","agent":"mailer","messages":[{"role":"user","content":[{"type":"text","text":"Mail ops."}]},{"role":"assistant","content":[{"type":"tool-call","callId":"c1","name":"send","input":"{}"}]}],"step":1,"usage":{"inputTokens":10,"outputTokens":5},"pendingToolCalls":[{"callId":"c1","name":"send","input":"{}"}],"toolResults":[],"approvals":[{"requestId":"id-3","reason":"send needs approval","call":{"callId":"c1","name":"send","input":"{}"},"effect":"external"}]}'

describe('usage details', () => {
  it('FR-RES1: given two usages with detail counts, two without, and a run whose two model calls report cachedInputTokens 4 and none, when addUsage sums them and the run ends, then each detail is summed when either side has it, absent when neither has, and RunResult.usage and StepContext.usage hold cachedInputTokens 4 without being estimated', async () => {
    expect(
      addUsage(
        { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 },
        { inputTokens: 6, outputTokens: 2, reasoningTokens: 1 },
      ),
    ).toEqual({ inputTokens: 16, outputTokens: 7, cachedInputTokens: 4, reasoningTokens: 1 })
    const plain = addUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 })
    expect(plain).toEqual({ inputTokens: 4, outputTokens: 6 })
    expect(detailKeys(plain)).toEqual([])

    const seen: Usage[] = []
    const watch: Middleware = {
      beforeModel(ctx) {
        seen.push(ctx.usage)
        return { kind: 'proceed' }
      },
    }
    const model = scriptedModel([
      toolTurn('look', { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 }),
      textTurn(['Done.'], 20, 3),
    ])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [look],
      middleware: [watch],
      budget: { maxSteps: 3 },
      ...settings(),
    })
    const run = agent.run('Look.')
    const events = await collect(run)
    const result = await run.result

    expect(usageOf(events)).toEqual([
      { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 },
      { inputTokens: 20, outputTokens: 3 },
    ])
    expect(seen).toEqual([
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 },
    ])
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 8, cachedInputTokens: 4 })
    expect(result.usage.estimated).toBeUndefined()
  })

  it('FR-RES2: given a finish part whose detail counts are -1, 1.5 and "3", then a run state serialized before the detail fields existed, when the model call is charged and the state resumes, then each invalid detail is absent, the totals are charged as before, and the resumed usage has no detail key', async () => {
    // A provider is not trusted: the counts come as parsed JSON, whatever their type.
    const reported: ReportedUsage = JSON.parse(
      '{"inputTokens":10,"outputTokens":5,"cachedInputTokens":-1,"cacheWriteInputTokens":1.5,"reasoningTokens":"3"}',
    )
    const model = scriptedModel([toolTurn('look', reported), textTurn(['Done.'], 20, 3)])
    const agent = defineAgent({
      name: 'reader',
      model,
      tools: [look],
      budget: { maxSteps: 3 },
      ...settings(),
    })
    const run = agent.run('Look.')
    const usage = usageOf(await collect(run))
    expect(usage).toEqual([
      { inputTokens: 10, outputTokens: 5 },
      { inputTokens: 20, outputTokens: 3 },
    ])
    expect(usage.flatMap(detailKeys)).toEqual([])
    expect((await run.result).usage).toEqual({ inputTokens: 30, outputTokens: 8 })

    const state: SerializedRunState = JSON.parse(stateBeforeDetails)
    const carried: Usage[] = []
    const mailer = defineAgent({
      name: 'mailer',
      model: scriptedModel([textTurn(['Sent.'], 20, 3)]),
      tools: [send],
      middleware: [
        {
          beforeModel(ctx) {
            carried.push(ctx.usage)
            return { kind: 'proceed' }
          },
        },
      ],
      budget: { maxSteps: 3 },
      ...settings(),
    })
    const requestId = state.approvals[0]?.requestId ?? ''
    const resumed = mailer.run(undefined, {
      resume: state,
      approvals: { [requestId]: { answer: 'approved' } },
    })
    await collect(resumed)
    const result = await resumed.result
    expect(result.stopReason).toBe('end')
    // The state's usage is carried into the resumed run; the result counts this execution's calls.
    expect(carried).toEqual([{ inputTokens: 10, outputTokens: 5 }])
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 3 })
    expect([...carried, result.usage].flatMap(detailKeys)).toEqual([])
  })
})
