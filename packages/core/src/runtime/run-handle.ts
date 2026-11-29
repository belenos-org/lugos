// SPDX-License-Identifier: CECILL-C
import { LugosError } from '../domain/errors.ts'
import type { AgentEvent } from '../domain/events.ts'
import type { RunResult } from '../domain/run-result.ts'
import { resultFromEvents } from '../domain/run-result.ts'

/**
 * A single-consumer stream of a run's events, plus its result folded from the same events.
 * Nothing runs until the handle is iterated or `result` is read. When nobody iterates, `result`
 * drains the stream itself. A second iteration, or one after `result` claimed the stream, throws.
 */
export interface RunHandle extends AsyncIterable<AgentEvent> {
  readonly result: Promise<RunResult>
}

export function createRunHandle(source: AsyncIterator<AgentEvent>): RunHandle {
  const seen: AgentEvent[] = []
  let consumer: 'none' | 'iterator' | 'result' = 'none'
  let result: Promise<RunResult> | undefined
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })

  const pull = async (): Promise<IteratorResult<AgentEvent, undefined>> => {
    const next = await source.next()
    if (next.done === true) {
      release()
      return { done: true, value: undefined }
    }
    seen.push(next.value)
    return next
  }
  const drain = async (): Promise<RunResult> => {
    while ((await pull()).done !== true) {}
    return resultFromEvents(seen)
  }

  return {
    [Symbol.asyncIterator]() {
      if (consumer !== 'none') {
        throw new LugosError(
          'run_consumed',
          `the run's events were already consumed by ${consumer}`,
        )
      }
      consumer = 'iterator'
      return {
        next: pull,
        // Breaking out of the loop hands the rest of the stream to `result`.
        return: async () => {
          release()
          return { done: true, value: undefined }
        },
      }
    },
    get result() {
      if (result === undefined) {
        if (consumer === 'none') consumer = 'result'
        result = consumer === 'iterator' ? released.then(drain) : drain()
      }
      return result
    },
  }
}
