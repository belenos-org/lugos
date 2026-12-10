// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The otel fixtures (ADR 0018, section 13; FR-LANG30): the span trees and metric records of runs
// traced by `tracedAgent` through a hand-written recording tracer and meter, the structural
// interfaces the Python and Rust implementations take (no OpenTelemetry package). `setup` holds the
// run (`agents.ts`) and the trace options as data: the tracer's clock, `content`, `agentId`,
// `prompt`, `runAttributes` and whether a meter is given. `spans` lists each span in start order:
// `id` (`span-<n>`, by start), `parent` (an id, or `null` for a root), `name`, `kind` (`internal`
// or `client`), `start` and `end` in milliseconds, the attributes it ended with, and `status`
// (`unset` or `error`). `instruments` lists the instruments created on the meter (`name`, `kind`,
// `unit`, `buckets`), `measurements` each recorded value with its attributes, in order.
import type { Agent } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fixedClock } from '@lugos/testing'
import {
  type Attributes,
  type AttributeValue,
  type Counter,
  type Histogram,
  type HrTime,
  type Meter,
  type Span,
  SpanKind,
  SpanStatusCode,
  type TimeInput,
  type Tracer,
  trace,
} from '@opentelemetry/api'
import { canonicalize } from '../canonical.ts'
import { agentOf, type RunSetup, textReply, toolReply } from './agents.ts'

type TraceSetup = {
  readonly clock: { readonly start: number; readonly step: number }
  readonly content?: 'none' | 'span'
  readonly agentId?: string
  readonly prompt?: { readonly name: string; readonly version: string }
  readonly runAttributes?: { readonly [key: string]: string | number | boolean }
  readonly meter: boolean
}

type OtelCase = {
  readonly source: string
  readonly title: string
  readonly run: RunSetup
  readonly trace: TraceSetup
}

type Recorded = {
  id: string
  parent: string | null
  name: string
  kind: 'internal' | 'client'
  start: number
  end: number | null
  attributes: Record<string, AttributeValue | undefined>
  status: 'unset' | 'error'
}

const ms = (time: TimeInput | undefined): number | null => {
  if (time === undefined) return null
  if (Array.isArray(time)) {
    const [seconds, nanos] = time as HrTime
    return seconds * 1000 + nanos / 1e6
  }
  return typeof time === 'number' ? time : time.getTime()
}

/** A tracer that keeps every span it starts, its parent read from the context it is given. */
export function recordingTracer() {
  const spans: Recorded[] = []
  const records = new WeakMap<Span, Recorded>()
  const tracer: Tracer = {
    startSpan(name, options = {}, context) {
      const parentSpan = context && trace.getSpan(context)
      const parent = parentSpan ? (records.get(parentSpan)?.id ?? null) : null
      const record: Recorded = {
        id: `span-${spans.length + 1}`,
        parent,
        name,
        kind: options.kind === SpanKind.CLIENT ? 'client' : 'internal',
        start: ms(options.startTime) ?? 0,
        end: null,
        attributes: { ...options.attributes },
        status: 'unset',
      }
      spans.push(record)
      const spanId = spans.length.toString(16).padStart(16, '0')
      const span: Span = {
        spanContext: () => ({ traceId: '0'.repeat(31).concat('1'), spanId, traceFlags: 1 }),
        setAttribute(key, value) {
          record.attributes[key] = value
          return span
        },
        setAttributes(attributes: Attributes) {
          Object.assign(record.attributes, attributes)
          return span
        },
        addEvent: () => {
          throw new Error('lugos added a span event')
        },
        addLink: () => span,
        addLinks: () => span,
        setStatus(status) {
          if (status.code === SpanStatusCode.ERROR) record.status = 'error'
          return span
        },
        updateName: () => {
          throw new Error('lugos renamed a span')
        },
        end(time) {
          record.end = ms(time)
        },
        isRecording: () => record.end === null,
        recordException: () => {
          throw new Error('lugos recorded an exception')
        },
      }
      records.set(span, record)
      return span
    },
    startActiveSpan: (): never => {
      throw new Error('lugos started an active span')
    },
  }
  return { tracer, spans }
}

/** A meter that keeps each histogram and counter created and each value recorded. */
function recordingMeter() {
  const instruments: {
    name: string
    kind: string
    unit: string | null
    buckets: number[] | null
  }[] = []
  const measurements: { name: string; value: number; attributes: Attributes }[] = []
  const refuse = (kind: string) => (): never => {
    throw new Error(`lugos created a ${kind}`)
  }
  const meter: Meter = {
    createHistogram(name, options): Histogram {
      instruments.push({
        name,
        kind: 'histogram',
        unit: options?.unit ?? null,
        buckets: options?.advice?.explicitBucketBoundaries ?? null,
      })
      return { record: (value, attributes = {}) => measurements.push({ name, value, attributes }) }
    },
    createCounter(name, options): Counter {
      instruments.push({ name, kind: 'counter', unit: options?.unit ?? null, buckets: null })
      return { add: (value, attributes = {}) => measurements.push({ name, value, attributes }) }
    },
    createGauge: refuse('gauge'),
    createUpDownCounter: refuse('up-down counter'),
    createObservableGauge: refuse('observable gauge'),
    createObservableCounter: refuse('observable counter'),
    createObservableUpDownCounter: refuse('observable up-down counter'),
    addBatchObservableCallback: refuse('batch callback'),
    removeBatchObservableCallback: refuse('batch callback'),
  }
  return { meter, instruments, measurements }
}

const lookup = (
  outcome: RunSetup['tools'][number]['calls'][string],
): RunSetup['tools'][number] => ({
  name: 'lookup',
  description: 'Looks an order up.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  effect: 'read',
  calls: { 'call-1': outcome },
})

const run = (turns: RunSetup['model']['turns'], tools: RunSetup['tools']): RunSetup => ({
  agent: { name: 'reader', instructions: 'Answer with the tools.', budget: { maxSteps: 5 } },
  model: { id: 'prov:mod', turns },
  tools,
  clock: { start: 0, step: 1 },
  ids: { prefix: 'lugos-' },
  input: 'Find order A-1.',
})

const START = 1_764_662_400_123

const CASES: Readonly<Record<string, OtelCase>> = {
  'tool-then-text': {
    source: 'packages/otel/test/acceptance/conventions.test.ts',
    title:
      "FR-OT1: given the vendored fixture of semantic-conventions-genai v0.1.0 and tracedAgent(agent, { tracer, clock }) with a model prov:mod, a conversation, a script whose step 1 calls a tool and whose step 2 ends with text, when it runs, then the exported spans are invoke_agent, two chat mod and one execute_tool with the fixture's kinds, the chat and tool spans children of the agent span, each holding the fixture's required and set attributes with the run's values and none it omits, the agent span lugos.run.id, times equal to the clock's readings as HrTime, GEN_AI_SEMCONV 'v0.1.0', a model id without ':' giving both attributes the whole id, and the agent span parented by the parent option's span or a root without it",
    run: run(
      [toolReply('call-1', 'lookup', { id: 'A-1' }, 11, 3), textReply('Found it.', 20, 7)],
      [lookup({ value: { status: 'shipped' } })],
    ),
    trace: {
      clock: { start: START, step: 250 },
      agentId: 'agent-7',
      prompt: { name: 'finder', version: '3' },
      runAttributes: { team: 'ops', shard: 2 },
      meter: true,
    },
  },
  'tool-error-with-content': {
    source: 'packages/otel/test/usage/read-run-outcomes-from-spans.test.ts',
    title:
      'FR-OT2: given a reply with a tool call that returns a tool_failed error and a tool call a middleware denies, when the traced run ends, then the failed tool span has error.type tool_failed and status ERROR, the denied one lugos.tool.result denied, no error.type and status UNSET, and the other spans stay UNSET',
    run: run(
      [toolReply('call-1', 'lookup', { id: 'A-1' }), textReply('No such order.')],
      [lookup({ error: { code: 'tool_failed', message: 'no such order' } })],
    ),
    trace: { clock: { start: 0, step: 1 }, content: 'span', meter: true },
  },
  'model-stream-cut': {
    source: 'packages/otel/test/usage/read-run-outcomes-from-spans.test.ts',
    title:
      'given a model stream cut before its finish, and an afterTool hook that throws, when each run ends with run.error, then every span still open ends with status ERROR and error.type set to the error code, else to its name',
    run: run([[{ type: 'text-delta', delta: 'Partial' }]], []),
    trace: { clock: { start: 1_000, step: 10 }, meter: false },
  },
}

/** One fixture file per case, by file name. */
export async function otelFixtures(): Promise<Map<string, unknown>> {
  const files = new Map<string, unknown>()
  for (const [name, { source, title, run: setup, trace: options }] of Object.entries(CASES)) {
    const { tracer, spans } = recordingTracer()
    const metrics = recordingMeter()
    const agent: Agent<unknown, unknown> = tracedAgent(agentOf(setup), {
      tracer,
      clock: fixedClock(options.clock.start, options.clock.step),
      ...(options.content !== undefined && { content: options.content }),
      ...(options.agentId !== undefined && { agentId: options.agentId }),
      ...(options.prompt !== undefined && { prompt: options.prompt }),
      ...(options.runAttributes !== undefined && {
        runAttributes: () => options.runAttributes ?? {},
      }),
      ...(options.meter && { meter: metrics.meter }),
    })
    for await (const _ of agent.run(setup.input)) {
    }
    files.set(`${name}.json`, {
      source,
      title,
      setup: canonicalize({ run: setup, trace: options }),
      spans: canonicalize(spans),
      instruments: canonicalize(metrics.instruments),
      measurements: canonicalize(metrics.measurements),
    })
  }
  return files
}
