// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The test oracle (ADR 0010, section 5): the official OpenTelemetry SDK, with an in-memory
// exporter and a processor that counts started spans, never registered globally unless a test
// does it. Plus scripted agents over offline models, fixed clocks and sequential ids.
import type {
  AgentConfig,
  AgentEvent,
  JournalEntry,
  ModelPort,
  ModelStreamPart,
  Save,
  SavePort,
  Tool,
} from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import type { HrTime } from '@opentelemetry/api'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'

/** A provider whose spans are kept in memory, with counts of started spans and of exports. */
export function memoryTracing() {
  const memory = new InMemorySpanExporter()
  const counts = { started: 0, ended: 0, exports: 0 }
  const exporter: SpanExporter = {
    export(spans, done) {
      counts.exports += 1
      memory.export(spans, done)
    },
    shutdown: () => memory.shutdown(),
  }
  const simple = new SimpleSpanProcessor({ exporter })
  const counting: SpanProcessor = {
    onStart(span, parent) {
      counts.started += 1
      simple.onStart(span, parent)
    },
    onEnd(span) {
      counts.ended += 1
      simple.onEnd(span)
    },
    forceFlush: () => simple.forceFlush(),
    shutdown: () => simple.shutdown(),
  }
  const provider = new TracerProvider({ spanProcessors: [counting] })
  return {
    provider,
    counts,
    tracer: provider.getTracer('lugos-otel-test'),
    /** Every ended span, once the processor has exported them. */
    async spans(): Promise<ReadableSpan[]> {
      await provider.forceFlush()
      return memory.getFinishedSpans()
    },
    /** Forgets the spans exported so far; the counts go on. */
    reset: () => memory.reset(),
  }
}

/** Milliseconds as the SDK's `[seconds, nanoseconds]`. */
export function hr(ms: number): HrTime {
  return [Math.floor(ms / 1000), (ms % 1000) * 1e6]
}

/** The span named `name`; fails when there is none or more than one. */
export function only(spans: readonly ReadableSpan[], name: string): ReadableSpan {
  const found = spans.filter((span) => span.name === name)
  if (found.length !== 1) throw new Error(`${found.length} spans are named ${name}`)
  const [span] = found
  if (span === undefined) throw new Error(`no span is named ${name}`)
  return span
}

/** The spans whose name starts with `prefix`. */
export function named(spans: readonly ReadableSpan[], prefix: string): ReadableSpan[] {
  return spans.filter((span) => span.name.startsWith(prefix))
}

type ToolCallScript = { readonly callId: string; readonly name: string; readonly input?: string }

/**
 * A reply that streams `deltas`, calls `calls`, then finishes with `usage`; without `finish` the
 * stream ends with no finish part.
 */
export function reply(
  deltas: readonly string[],
  calls: readonly ToolCallScript[] = [],
  usage = { inputTokens: 10, outputTokens: 5 },
  finish = true,
): ModelStreamPart[] {
  return [
    ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
    ...calls.map(
      ({ callId, name, input }): ModelStreamPart => ({
        type: 'tool-call',
        callId,
        name,
        input: input ?? '{}',
      }),
    ),
    ...(finish
      ? [
          {
            type: 'finish',
            finishReason: { unified: calls.length > 0 ? 'tool-calls' : 'stop' },
            usage,
          } as const,
        ]
      : []),
  ]
}

/** A read tool whose `execute` is given. */
export function tool(name: string, execute: Tool['execute'] = () => ({ ok: true })): Tool {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'read',
    execute,
  }
}

type Setup = Partial<Omit<AgentConfig, 'model' | 'name' | 'output' | 'endOn'>>

/** An agent named `reader` over `model`, with a fixed clock and sequential ids. */
export function agentOver(model: ModelPort, setup: Setup = {}) {
  return defineAgent({
    name: 'reader',
    model,
    budget: { maxSteps: 5 },
    clock: fixedClock(0),
    ids: sequentialIds('lugos-'),
    ...setup,
  })
}

/** Every event of a run, in order. */
export async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

/** A save port that keeps every save and answers `ok`. */
export function memorySavePort(journal: readonly JournalEntry[] = []) {
  const saves: Save[] = []
  const port: SavePort = {
    journal,
    save(save) {
      saves.push(save)
      return Promise.resolve({ kind: 'ok' })
    },
  }
  return { port, saves }
}
