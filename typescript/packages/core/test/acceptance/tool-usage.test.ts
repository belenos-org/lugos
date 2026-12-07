// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage reported by a tool (M13, ADR 0016, section 6): `ctx.reportUsage`, charged when the tool
// call settles, journaled with its outcome and charged exactly once across a recovery.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  JournalEntry,
  Middleware,
  ReportedUsage,
  Save,
  SerializedRunState,
  Tool,
  ToolContext,
  Usage,
} from '../../src/index.ts'
import { defineAgent, toolElicitation } from '../../src/index.ts'
import { savePort } from '../support/save-port.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const settings = () => ({ clock: fixedClock(), ids: sequentialIds() })
const usageOf = (events: readonly AgentEvent[]): Usage[] =>
  events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []))
const kinds = (events: readonly AgentEvent[]) => events.map((event) => event.type)

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** A read tool named `work` whose `execute` is given. */
const work = (execute: Tool['execute'], fields: Partial<Tool> = {}): Tool => ({
  name: 'work',
  description: 'Works.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute,
  ...fields,
})

/** Runs an agent over `tool` whose model calls it once, then answers. */
async function runWith(tool: Tool, middleware: Middleware[] = [], maxOutputTokens?: number) {
  const model = scriptedModel([toolTurn([['c1', 'work', '{}']]), textTurn(['Done.'], 20, 7)])
  const agent = defineAgent({
    name: 'worker',
    model,
    tools: [tool],
    middleware,
    budget: { maxSteps: 3, ...(maxOutputTokens !== undefined && { maxOutputTokens }) },
    ...settings(),
  })
  const run = agent.run('Work.')
  const events = await collect(run)
  return { model, events, result: await run.result }
}

const modelUsage = { inputTokens: 10, outputTokens: 5 }
const answerUsage = { inputTokens: 20, outputTokens: 7 }

describe('usage reported by a tool', () => {
  it('FR-CTX9: given tools that report usage then return, throw, ask, report late, report invalid counts, and a needsApproval predicate that reports, when each runs in an agent, then each settled call gives one usage event holding the sum, emitted when it settles, before its tool.result or the interrupt event, the interrupted state including it; the throwing tool is charged; the late and the predicate reports are ignored; invalid counts are dropped and the usage is estimated; RunResult.usage and the next StepContext.usage include it', async () => {
    // Reports twice, then returns.
    const seen: Usage[] = []
    const watch: Middleware = {
      beforeModel(ctx) {
        seen.push(ctx.usage)
        return { kind: 'proceed' }
      },
    }
    const twice = await runWith(
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: 10, outputTokens: 5 })
        ctx.reportUsage?.({ inputTokens: 1, outputTokens: 1, cachedInputTokens: 2 })
        return 'worked'
      }),
      [watch],
    )
    const summed = { inputTokens: 11, outputTokens: 6, cachedInputTokens: 2 }
    expect(usageOf(twice.events)).toEqual([modelUsage, summed, answerUsage])
    const toolPhase = kinds(twice.events).slice(kinds(twice.events).indexOf('tool.call'))
    expect(toolPhase.slice(0, 3)).toEqual(['tool.call', 'usage', 'tool.result'])
    expect(twice.result.usage).toEqual({ inputTokens: 41, outputTokens: 18, cachedInputTokens: 2 })
    expect(seen).toEqual([
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 21, outputTokens: 11, cachedInputTokens: 2 },
    ])

    // Reports, then throws: charged all the same.
    const thrown = await runWith(
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: 3, outputTokens: 2 })
        throw new Error('broken')
      }),
    )
    expect(usageOf(thrown.events)).toEqual([
      modelUsage,
      { inputTokens: 3, outputTokens: 2 },
      answerUsage,
    ])

    // Reports, then asks: the usage event comes before the interrupt, and the state holds it.
    const asked = await runWith(
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: 4, outputTokens: 1 })
        return toolElicitation({ message: 'Which one?', requestedSchema: { type: 'object' } })
      }),
    )
    expect(kinds(asked.events).slice(-4)).toEqual([
      'tool.call',
      'usage',
      'interrupt',
      'run.finished',
    ])
    expect(usageOf(asked.events).at(-1)).toEqual({ inputTokens: 4, outputTokens: 1 })
    expect(asked.result.state?.usage).toEqual({ inputTokens: 14, outputTokens: 6 })

    // Reports after its outcome settled: ignored.
    let later: ToolContext['reportUsage']
    const late = await runWith(
      work((_input, ctx) => {
        later = ctx.reportUsage
        return 'worked'
      }),
      [
        {
          beforeModel(ctx) {
            if (ctx.step === 2) later?.({ inputTokens: 100, outputTokens: 100 })
            return { kind: 'proceed' }
          },
        },
      ],
    )
    expect(later).toBeTypeOf('function')
    expect(usageOf(late.events)).toEqual([modelUsage, answerUsage])

    // Invalid counts: dropped, and the usage is estimated.
    const invalid = await runWith(
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: -1, outputTokens: 1.5 })
        return 'worked'
      }),
    )
    expect(usageOf(invalid.events)).toEqual([
      modelUsage,
      { inputTokens: 0, outputTokens: 0, estimated: true },
      answerUsage,
    ])

    // A missing count is zero, a tool's worst case: the usage stays exact.
    const partial = await runWith(
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: 50 })
        return 'worked'
      }),
    )
    expect(usageOf(partial.events)[1]).toEqual({ inputTokens: 50, outputTokens: 0 })
    expect(partial.result.usage).toEqual({ inputTokens: 80, outputTokens: 12 })

    // A needsApproval predicate has no reporter.
    let predicateReporter: unknown = 'unset'
    const predicate = await runWith(
      work(() => 'worked', {
        needsApproval: (_input, ctx) => {
          predicateReporter = ctx.reportUsage
          ctx.reportUsage?.({ inputTokens: 9, outputTokens: 9 })
          return false
        },
      }),
    )
    expect(predicateReporter).toBeUndefined()
    expect(usageOf(predicate.events)).toEqual([modelUsage, answerUsage])
  })

  it("FR-CTX10: given budget maxOutputTokens 100 and a tool that reports outputTokens 60, then one that reports outputTokens 200, when the run's next step is planned, then the next request's maxOutputTokens is 100 minus the model's and the tool's output tokens, and with 200 the run ends with budget before the next model call", async () => {
    const reporting = (outputTokens: number) =>
      work((_input, ctx) => {
        ctx.reportUsage?.({ inputTokens: 0, outputTokens })
        return 'worked'
      })

    const sixty = await runWith(reporting(60), [], 100)
    expect(sixty.model.requests.map((request) => request.maxOutputTokens)).toEqual([100, 35])

    const twoHundred = await runWith(reporting(200), [], 100)
    expect(twoHundred.model.requests).toHaveLength(1)
    expect(twoHundred.result.stopReason).toBe('budget')
  })

  it('FR-CTX30: given a durable run whose write tool reports { inputTokens: 5, outputTokens: 3 }, killed after its settle save point, then killed after the next save point, when each is recovered, then the tool is not executed again and its usage is charged exactly once across the usage events of the two executions; the remaining charges are the model calls', async () => {
    const reported: ReportedUsage = { inputTokens: 5, outputTokens: 3 }
    let executed = 0
    const write = work(
      (_input, ctx) => {
        executed++
        ctx.reportUsage?.(reported)
        return 'written'
      },
      { effect: 'write' },
    )
    const answer = textTurn(['Done.'], 20, 7)
    const build = (turns = [toolTurn([['c1', 'work', '{}']]), answer]) =>
      defineAgent({
        name: 'writer',
        model: scriptedModel(turns),
        tools: [write],
        budget: { maxSteps: 3 },
        ...settings(),
      })
    /** Runs until the save that `kill` picks, which is written but whose execution then dies. */
    const killedAt = async (kill: (save: Save, index: number) => boolean) => {
      let killed = -1
      const port = savePort({
        answer: (save, index) => {
          if (killed < 0 && kill(save, index)) killed = index
          return killed === index ? 'lost' : 'ok'
        },
      })
      const events = await port.collect(build().run('Write.', { durable: port }))
      const saves = port.saves.map(({ save }) => save)
      const journal = new Map<string, JournalEntry>()
      for (const save of saves) if ('entry' in save) journal.set(save.entry.key, save.entry)
      const checkpoint = saves.findLast(
        (save): save is Extract<Save, { state: SerializedRunState }> =>
          (save.point === 'created' || save.point === 'model' || save.point === 'reply') &&
          'state' in save,
      )
      if (checkpoint === undefined) throw new Error('no checkpoint')
      return { events, state: checkpoint.state, journal: [...journal.values()] }
    }
    const recover = async (crash: Awaited<ReturnType<typeof killedAt>>) => {
      const port = savePort({ journal: crash.journal })
      return port.collect(build([answer]).run(undefined, { resume: crash.state, durable: port }))
    }
    const toolCharges = (events: readonly AgentEvent[]) =>
      usageOf(events).filter((usage) => usage.inputTokens === 5 && usage.outputTokens === 3)

    // Killed after the settle save point: recovered from the reply checkpoint.
    executed = 0
    const afterSettle = await killedAt((save) => save.point === 'settle')
    expect(afterSettle.state.saved).toEqual({ point: 'reply' })
    const fromReply = await recover(afterSettle)
    expect(executed).toBe(1)
    expect(toolCharges([...afterSettle.events, ...fromReply])).toHaveLength(1)
    expect(usageOf(fromReply)).toEqual([{ inputTokens: 5, outputTokens: 3 }, answerUsage])
    expect(fromReply.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Done.' })

    // Killed after the next save point, the second model checkpoint.
    executed = 0
    let settled = false
    const afterNext = await killedAt((save) => {
      if (save.point === 'settle') settled = true
      return settled && save.point === 'model'
    })
    expect(afterNext.state).toMatchObject({ step: 2, saved: { point: 'model' } })
    expect(afterNext.state.usage).toEqual({ inputTokens: 15, outputTokens: 8 })
    const fromModel = await recover(afterNext)
    expect(executed).toBe(1)
    expect(toolCharges([...afterNext.events, ...fromModel])).toHaveLength(1)
    const [lost] = usageOf(fromModel)
    expect(lost?.estimated).toBe(true)
  })
})
