// SPDX-License-Identifier: CECILL-C
import type { Budget } from '../domain/budget.ts'
import { LugosConfigError } from '../domain/errors.ts'
import type { Message } from '../domain/messages.ts'
import type { PriceTable } from '../domain/money.ts'
import { initialRunState } from '../domain/run-state.ts'
import type { Clock, IdGen } from '../ports/clock.ts'
import type { ModelPort } from '../ports/model.ts'
import type { Tool } from '../ports/tool.ts'
import { systemClock } from './clock.ts'
import { randomIds } from './ids.ts'
import { runLoop } from './loop.ts'
import type { RunHandle } from './run-handle.ts'
import { createRunHandle } from './run-handle.ts'

/**
 * What `defineAgent` needs. `clock` and `ids` default to the system time and random UUIDs;
 * `maxParallelTools` bounds the tool calls of one reply that run at the same time (default 4).
 */
export type AgentConfig<Context = unknown> = {
  readonly name: string
  readonly instructions?: string
  readonly model: ModelPort
  readonly tools?: readonly Tool<unknown, Context>[]
  readonly maxParallelTools?: number
  readonly budget: Budget
  readonly prices?: PriceTable
  readonly clock?: Clock
  readonly ids?: IdGen
}

export type RunOptions<Context = unknown> = {
  /** The caller's own value, passed to tools and hooks. */
  readonly context?: Context
  readonly signal?: AbortSignal
}

/** An immutable agent definition. It holds no run state. */
export interface Agent<Context = unknown> {
  readonly name: string
  run(input: string, options?: RunOptions<Context>): RunHandle
}

/** Validates the configuration and returns an agent. It performs no I/O and starts nothing. */
export function defineAgent<Context = unknown>(config: AgentConfig<Context>): Agent<Context> {
  const { name, instructions, model, budget, prices, tools = [], maxParallelTools = 4 } = config
  const price = prices?.[model.id]
  if (!Number.isInteger(maxParallelTools) || maxParallelTools < 1) {
    throw new LugosConfigError(
      `maxParallelTools must be a positive integer, not ${maxParallelTools}`,
    )
  }
  if (budget.maxCost) {
    if (!price) throw new LugosConfigError(`maxCost is set but no price is given for ${model.id}`)
    if (price.currency !== budget.maxCost.currency) {
      throw new LugosConfigError(
        `the price of ${model.id} is in ${price.currency} but maxCost is in ${budget.maxCost.currency}`,
      )
    }
  }
  const clock = config.clock ?? systemClock
  const ids = config.ids ?? randomIds
  const specs = tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }))

  return Object.freeze({
    name,
    run(input: string, options?: RunOptions<Context>): RunHandle {
      const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: input }] }]
      if (instructions !== undefined) messages.unshift({ role: 'system', content: instructions })
      const events = (async function* () {
        yield* runLoop({
          model,
          tools,
          maxParallelTools,
          context: options?.context,
          ids,
          signal: options?.signal ?? new AbortController().signal,
          state: initialRunState(name, messages, { budget, ...(price && { price }), tools: specs }),
          start: { type: 'start', runId: ids.next(), at: clock.now() },
        })
      })()
      return createRunHandle(events)
    },
  })
}
