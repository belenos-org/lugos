// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The traced agent (ADR 0010, section 5): it runs the inner agent, re-yields every event
// unchanged and applies the fold's span operations to the caller's tracer, with explicit
// contexts only. It owns its iteration, so that a consumer that breaks out or only reads
// `result` is traced to the run's end.
import type {
  Agent,
  AgentEvent,
  Clock,
  RunHandle,
  RunInput,
  RunOptions,
  RunResult,
} from '@lugos/core'
import { LugosError } from '@lugos/core'
import type { HrTime, Meter, Context as OtelContext, Span, Tracer } from '@opentelemetry/api'
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { INSTRUMENTS, type Measurement, metricFold } from '../domain/metrics.ts'
import { type Redact, type SpanOp, spans, traceState } from '../domain/spans.ts'
import type { TraceCarrier } from './carrier.ts'
import { systemClock } from './clock.ts'

/**
 * `tracer` is the caller's, from its own provider. `clock` times the spans (default: the system
 * time); `parent` holds the agent span's parent (default: none, a root span); `content: 'span'`
 * records the run's input and output and the tool calls' arguments and results (default
 * `'none'`). `agentId`, the caller's stable id, is recorded as `gen_ai.agent.id` on every span;
 * `runAttributes` gives the caller's attributes of each run's agent span, which lugos's own
 * attributes overwrite. Neither has a default: lugos never sets an identity. `prompt`, the
 * caller's prompt name and version, is recorded as `gen_ai.prompt.name` and
 * `gen_ai.prompt.version` on each `chat` span only. `redact`, the caller's function, replaces what
 * must not be recorded in each content attribute, string leaf by string leaf (ADR 0016, section
 * 9): the input (`'user'`), each tool call's arguments (`'tool.arguments'`), each tool result
 * (`'tool.result'`) and the output (`'assistant'`); with `content: 'none'` it is never called.
 * `meter`, the caller's, records the GenAI metrics of the same conventions (ADR 0017, section 8):
 * its instruments are created once, here, and none without it. `carrier` gives each run's
 * `TraceCarrier` (for example from its context), which the run's spans fill (section 9).
 */
export type TraceOptions<Context = unknown> = {
  readonly tracer: Tracer
  readonly clock?: Clock
  readonly parent?: OtelContext
  readonly content?: 'none' | 'span'
  readonly agentId?: string
  readonly prompt?: { readonly name: string; readonly version: string }
  readonly redact?: Redact
  readonly meter?: Meter
  readonly carrier?: (options: RunOptions<Context>) => TraceCarrier | undefined
  readonly runAttributes?: (
    options: RunOptions<Context>,
  ) => Readonly<Record<string, string | number | boolean>>
}

/** An agent whose runs record spans of the GenAI semantic conventions, derived from events. */
export function tracedAgent<Context, Output>(
  agent: Agent<Context, Output>,
  options: TraceOptions<Context>,
): Agent<Context, Output> {
  const { tracer, clock = systemClock, parent = ROOT_CONTEXT, content = 'none' } = options
  const { agentId, runAttributes, prompt, redact, meter } = options
  const record = meter && recorder(meter)
  return Object.freeze({
    name: agent.name,
    run(input: RunInput | undefined, runOptions?: RunOptions<Context>): RunHandle<Output> {
      const own = new AbortController()
      const given = runOptions?.signal
      const signal = given ? AbortSignal.any([given, own.signal]) : own.signal
      const inner = agent.run(input, { ...runOptions, signal })
      const conversation = runOptions?.conversation?.id ?? runOptions?.resume?.conversation?.id
      const attributes = runAttributes?.(runOptions ?? {})
      let state = traceState({
        content,
        input,
        conversation,
        agentId,
        runAttributes: attributes,
        prompt,
        redact,
      })
      const open = new Map<string, Span>()
      let agentContext = parent
      const measure = record && metricFold()
      const carrier = options.carrier?.(runOptions ?? {})
      // Each call to the caller's tracer is guarded: an exception drops that operation, never
      // the run, and a span whose attributes or status failed still ends.
      const apply = (op: SpanOp) => {
        if (op.op === 'start') {
          const kind = op.kind === 'client' ? SpanKind.CLIENT : SpanKind.INTERNAL
          const context = op.key === 'agent' ? parent : agentContext
          const span = quietly(() =>
            tracer.startSpan(
              op.name,
              { kind, startTime: hr(op.at), attributes: op.attributes },
              context,
            ),
          )
          if (span === undefined) return
          if (op.key === 'agent') agentContext = trace.setSpan(parent, span)
          open.set(op.key, span)
          return
        }
        const span = open.get(op.key)
        if (span === undefined) return
        quietly(() => span.setAttributes(op.attributes))
        if (op.op === 'set') return
        if (op.failed) quietly(() => span.setStatus({ code: SpanStatusCode.ERROR }))
        open.delete(op.key)
        quietly(() => span.end(hr(op.at)))
      }

      let consumer: 'none' | 'iterator' | 'result' = 'none'
      const source = inner[Symbol.asyncIterator]()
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
        const now = clock.now()
        const step = spans(state, next.value, now)
        state = step.state
        for (const op of step.ops) apply(op)
        if (carrier && step.ops.length > 0) {
          // The open chat span, else the agent span: never a tool span, whose siblings run too.
          const chat = [...open].find(([key]) => key.startsWith('chat:'))?.[1]
          const current = chat ?? open.get('agent')
          carrier.set(current && trace.setSpan(parent, current))
        }
        if (record && measure)
          for (const measurement of measure(next.value, now)) quietly(() => record(measurement))
        ended ||= next.value.type === 'run.finished' || next.value.type === 'run.error'
        return next
      }
      const drain = async () => {
        while ((await pull()).done !== true) {}
        return inner.result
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
            // Breaking out aborts a run that has not ended, unless `result` was read, and folds
            // the rest of its events, so that every span ends.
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

/** Runs one call to the caller's tracer or meter: its exception stays out of the run. */
function quietly<T>(call: () => T): T | undefined {
  try {
    return call()
  } catch {
    return undefined
  }
}

/** Creates the instruments on the caller's meter; the result records one measurement. */
function recorder(meter: Meter): (measurement: Measurement) => void {
  const instruments = new Map(
    INSTRUMENTS.map(({ name, unit, buckets }) => {
      if (buckets === undefined) {
        const counter = meter.createCounter(name, { unit })
        return [name, counter.add.bind(counter)]
      }
      const advice = { explicitBucketBoundaries: [...buckets] }
      const histogram = meter.createHistogram(name, { unit, advice })
      return [name, histogram.record.bind(histogram)]
    }),
  )
  return ({ name, value, attributes }) => instruments.get(name)?.(value, attributes)
}

/** Milliseconds as `[seconds, nanoseconds]`: the SDK would read a small number as relative. */
function hr(ms: number): HrTime {
  return [Math.floor(ms / 1000), (ms % 1000) * 1e6]
}
