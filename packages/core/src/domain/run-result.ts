// SPDX-License-Identifier: CECILL-C
import type { SerializableError } from './errors.ts'
import type { AgentEvent, StopReason } from './events.ts'
import type { Money } from './money.ts'
import { addMoney } from './money.ts'
import type { SerializedRunState } from './run-state.ts'
import type { Usage } from './usage.ts'
import { addUsage, zeroUsage } from './usage.ts'

/**
 * The outcome of a run, folded from its events. Exactly one of `stopReason` (from
 * `run.finished`) and `error` (from `run.error`) is set. `output` is the text of the final
 * answer, or the validated value of a structured one.
 */
export type RunResult<Output = unknown> = {
  readonly output?: Output
  readonly usage: Usage
  readonly cost?: Money
  readonly stopReason?: StopReason
  readonly error?: SerializableError
  readonly state?: SerializedRunState
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Folds a run's events into its `RunResult`, so that the result never disagrees with the stream. */
export function resultFromEvents(events: Iterable<AgentEvent>): RunResult {
  const result: Mutable<RunResult> = { usage: zeroUsage }
  for (const event of events) {
    if (event.type === 'usage') {
      result.usage = addUsage(result.usage, event.usage)
      if (event.cost) result.cost = result.cost ? addMoney(result.cost, event.cost) : event.cost
    } else if (event.type === 'interrupt') {
      result.state = event.state
    } else if (event.type === 'run.finished') {
      result.stopReason = event.stopReason
      if (event.output !== undefined) result.output = event.output
    } else if (event.type === 'run.error') {
      result.error = event.error
    }
  }
  return result
}
