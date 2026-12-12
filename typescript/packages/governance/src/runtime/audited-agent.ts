// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audited agent (ADR 0017, section 6): it owns the iteration of the inner run, as the traced
// agent does, and gives the sink an entry for each auditable event before yielding it. A sink
// failure is fail-closed: a resume is never pulled, a run in progress is aborted and drained,
// and the outer stream ends with `run.error` coded `audit_failed`.
import {
  type Agent,
  type AgentEvent,
  LugosError,
  type RunHandle,
  type RunInput,
  type RunOptions,
  type RunResult,
  resultFromEvents,
} from '@lugos/core'
import { eventEntry, resumeEntries } from '../domain/audit.ts'
import { type AuditOptions, auditFailed, send } from './audit.ts'

/**
 * An agent whose runs give audit entries. A resume's `run.started` and `approval.applied` entries
 * are written before its first pull; a new run's `run.started` when its event arrives; then
 * `hook.decision`, `approval.raised` and `run.ended`. Each entry is accepted before its event is
 * yielded and before the next pull.
 */
export function auditedAgent<Context, Output>(
  agent: Agent<Context, Output>,
  options: AuditOptions,
): Agent<Context, Output> {
  const content = options.content === 'entry'
  return Object.freeze({
    name: agent.name,
    run(input: RunInput | undefined, runOptions: RunOptions<Context> = {}): RunHandle<Output> {
      const own = new AbortController()
      const given = runOptions.signal
      const signal = given ? AbortSignal.any([given, own.signal]) : own.signal
      const inner = agent.run(input, { ...runOptions, signal })
      const { resume, durable } = runOptions
      const parties = durable?.parties
      let failed = false
      const refused = (error: unknown): AgentEvent => {
        failed = true
        const failure = error instanceof LugosError ? error : auditFailed(error)
        const { name, message, code } = failure
        return { type: 'run.error', error: { name, message, code } }
      }

      async function* audit(): AsyncGenerator<AgentEvent> {
        const by = parties && { parties }
        let run = { runId: resume?.runId ?? '', agent: resume?.agent ?? agent.name, ...by }
        if (resume !== undefined) {
          try {
            const { approvals = {} } = runOptions
            for (const fields of resumeEntries(resume, approvals, content, parties)) {
              await send(options, fields)
            }
          } catch (error) {
            yield { type: 'run.started', runId: run.runId, agent: run.agent }
            yield refused(error)
            return
          }
        }
        const source = inner[Symbol.asyncIterator]()
        for (let next = await source.next(); next.done !== true; next = await source.next()) {
          const event = next.value
          if (event.type === 'run.started') run = { ...run, runId: event.runId, agent: event.agent }
          const fields = eventEntry(event, run, content, resume !== undefined)
          try {
            if (fields !== undefined) await send(options, fields)
          } catch (error) {
            // Nothing runs after the refused entry: the inner run saves its end, unyielded.
            own.abort()
            while ((await source.next()).done !== true) {}
            yield refused(error)
            return
          }
          yield event
        }
      }

      const stream = audit()
      const seen: AgentEvent[] = []
      let consumer: 'none' | 'iterator' | 'result' = 'none'
      let ended = false
      let result: Promise<RunResult<Output>> | undefined
      let release = () => {}
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const pull = async (): Promise<IteratorResult<AgentEvent, undefined>> => {
        const next = await stream.next()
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
        if (!failed) return inner.result
        const { output, ...folded } = resultFromEvents(seen)
        return folded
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
            // Breaking out aborts a run that has not ended, unless `result` was read, and audits
            // the rest of its events.
            return: async () => {
              if (!ended && result === undefined) own.abort()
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
