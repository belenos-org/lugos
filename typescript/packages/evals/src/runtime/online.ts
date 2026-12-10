// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Online scoring off the hot path (ADR 0014, section 9): a wrapper like the traced agent, that
// re-yields every event unchanged and starts the scoring of an ended run without awaiting it. No
// timer, no unhandled rejection: every failure goes to `onError`, and a full queue drops the run.
import type {
  Agent,
  AgentEvent,
  Clock,
  RunHandle,
  RunInput,
  RunOptions,
  RunResult,
} from '@lugos/core'
import { LugosError, resultFromEvents } from '@lugos/core'
import { type Feedback, type FeedbackLink, feedbackFrom } from '../domain/feedback.ts'
import type { ScoreResult, ScorerInput } from '../domain/score.ts'
import type { Scorer } from './scorers.ts'

/**
 * `sample(run)` chooses the runs to score (no default rate); results go to `sink`, timed by
 * `clock` and linked by `link(runId)`. At most `maxPending` scorings (default 64) are pending;
 * beyond, a run is dropped and reported to `onDrop`.
 */
export type OnlineOptions = {
  readonly scorers: readonly Scorer[]
  readonly sample: (run: ScorerInput) => boolean
  readonly sink: (records: readonly Feedback[]) => void | Promise<void>
  readonly clock: Clock
  readonly link?: (runId: string) => FeedbackLink
  readonly maxPending?: number
  readonly onError?: (error: unknown) => void
  readonly onDrop?: (runId: string) => void
}

/** An agent whose ended runs are scored; `flush()` resolves once no scoring is pending. */
export type ScoredAgent<Context, Output> = Agent<Context, Output> & {
  readonly flush: () => Promise<void>
}

/**
 * Wraps `agent` so that each run that ends with `run.finished` or `run.error` is scored by
 * `scorers`, with `case = { id: runId }`. A run interrupted for approval is scored when its resume
 * ends; a run aborted by an early `break` is not scored.
 */
export function scoredAgent<Context, Output>(
  agent: Agent<Context, Output>,
  options: OnlineOptions,
): ScoredAgent<Context, Output> {
  const pending = new Set<Promise<void>>()
  const report = (error: unknown) => {
    try {
      options.onError?.(error)
    } catch {
      // A throwing onError has nowhere left to report to.
    }
  }
  const score = async (input: ScorerInput, runId: string) => {
    const scores: Record<string, ScoreResult> = {}
    for (const scorer of options.scorers) {
      try {
        scores[scorer.name] = await scorer.score(input)
      } catch (error) {
        report(error)
        const reason = error instanceof Error ? error.message : String(error)
        scores[scorer.name] = { notScored: reason, code: 'scorer_failed' }
      }
    }
    const link = options.link?.(runId)
    await options.sink(feedbackFrom({ runId, scores, clock: options.clock, ...(link && { link }) }))
  }
  const ended = (events: readonly AgentEvent[]) => {
    const started = events.find((event) => event.type === 'run.started')
    const last = events.at(-1)
    if (started?.type !== 'run.started') return
    if (last?.type !== 'run.error' && last?.type !== 'run.finished') return
    if (last.type === 'run.finished' && last.stopReason === 'interrupted') return
    const input = { case: { id: started.runId }, events, result: resultFromEvents(events) }
    let chosen = false
    try {
      chosen = options.sample(input)
    } catch (error) {
      report(error)
    }
    if (!chosen) return
    if (pending.size >= (options.maxPending ?? 64)) {
      try {
        options.onDrop?.(started.runId)
      } catch (error) {
        report(error)
      }
      return
    }
    const task = score(input, started.runId).catch(report)
    pending.add(task)
    void task.finally(() => pending.delete(task))
  }

  return Object.freeze({
    name: agent.name,
    flush: async () => {
      while (pending.size > 0) await Promise.all(pending)
    },
    run(input: RunInput | undefined, runOptions?: RunOptions<Context>): RunHandle<Output> {
      const own = new AbortController()
      const given = runOptions?.signal
      const signal = given ? AbortSignal.any([given, own.signal]) : own.signal
      const inner = agent.run(input, { ...runOptions, signal })
      const source = inner[Symbol.asyncIterator]()
      const events: AgentEvent[] = []
      let consumer: 'none' | 'iterator' | 'result' = 'none'
      let result: Promise<RunResult<Output>> | undefined
      let broken = false
      let done = false
      let release = () => {}
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const pull = async (): Promise<IteratorResult<AgentEvent, undefined>> => {
        const next = await source.next()
        if (next.done !== true) {
          events.push(next.value)
          return next
        }
        // Reading `result` after the stream ended pulls again: the run is scored once.
        if (!done && !broken) ended(events)
        done = true
        release()
        return { done: true, value: undefined }
      }
      const drain = async () => {
        while ((await pull()).done !== true) {}
        return inner.result
      }
      const terminal = () => events.some((e) => e.type === 'run.finished' || e.type === 'run.error')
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
            // Breaking out aborts a run that has not ended, unless `result` was read; such a
            // run is not scored, and the rest of its events is drained.
            return: async () => {
              if (!terminal() && result === undefined) {
                broken = true
                own.abort()
              }
              await drain()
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
    },
  })
}
