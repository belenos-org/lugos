// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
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
export interface RunHandle<Output = unknown> extends AsyncIterable<AgentEvent> {
  readonly result: Promise<RunResult<Output>>
}

/**
 * `typed` recognises the output of the folded events as the agent's `Output`; `stop` aborts the
 * run, for a consumer that stops iterating before `result` is read.
 */
export function createRunHandle<Output>(
  source: AsyncIterator<AgentEvent>,
  typed: (output: unknown) => Output | undefined,
  stop: () => void = () => {},
): RunHandle<Output> {
  const seen: AgentEvent[] = []
  let consumer: 'none' | 'iterator' | 'result' = 'none'
  let result: Promise<RunResult<Output>> | undefined
  let ended = false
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
    ended ||= next.value.type === 'run.finished' || next.value.type === 'run.error'
    return next
  }
  const drain = async (): Promise<RunResult<Output>> => {
    while ((await pull()).done !== true) {}
    const { output, ...rest } = resultFromEvents(seen)
    const value = typed(output)
    return value === undefined ? rest : { ...rest, output: value }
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
        // Breaking out of the loop hands the rest of the stream to `result` once it is read;
        // before, it aborts a run that has not ended and drains it, which closes the model stream.
        return: async () => {
          if (result === undefined) {
            if (!ended) stop()
            while ((await pull()).done !== true) {}
          }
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
