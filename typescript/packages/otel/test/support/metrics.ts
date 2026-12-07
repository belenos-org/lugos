// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The metric test doubles of M14 (ADR 0017, section 8): the vendored fixture of the 14
// instruments, copied from `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0`
// (2026-11-21) with the file and line of each definition and of its bucket advice, and a
// hand-written `Meter` that records every instrument created and every measurement (the
// maintainer's rule: no metrics SDK, dev included).
import type {
  Counter,
  Histogram,
  Meter,
  MetricAttributes,
  MetricOptions,
  Observable,
} from '@opentelemetry/api'

const SECONDS = [
  0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92,
]
const TOKENS = [
  1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864,
]
const AGENT_SECONDS = [
  0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6, 900, 1800, 3600, 7200,
  14400, 43200, 86400,
]
const CALLS = [1, 2, 4, 8, 16, 32, 64, 128]

type Definition = {
  readonly name: string
  readonly kind: 'histogram' | 'counter'
  readonly unit: string
  readonly buckets?: readonly number[]
  /** The file under `docs/gen-ai/` and the line of the definition's table row. */
  readonly at: string
}

/** The 14 instruments of ADR 0017, section 8, as `v0.1.0` defines them. */
export const INSTRUMENTS: readonly Definition[] = [
  {
    name: 'gen_ai.client.inference.duration',
    kind: 'histogram',
    unit: 's',
    buckets: SECONDS,
    at: 'client-inference.md:524 (buckets :515)',
  },
  {
    name: 'gen_ai.client.inference.time_to_first_chunk',
    kind: 'histogram',
    unit: 's',
    buckets: SECONDS,
    at: 'client-inference.md:661 (buckets :652)',
  },
  {
    name: 'gen_ai.client.inference.time_per_output_chunk',
    kind: 'histogram',
    unit: 's',
    buckets: SECONDS,
    at: 'client-inference.md:786 (buckets :777)',
  },
  {
    name: 'gen_ai.client.inference.operation.input_tokens',
    kind: 'histogram',
    unit: '{token}',
    buckets: TOKENS,
    at: 'gen-ai-token-metrics.md:819 (buckets :810)',
  },
  {
    name: 'gen_ai.client.inference.operation.output_tokens',
    kind: 'histogram',
    unit: '{token}',
    buckets: TOKENS,
    at: 'gen-ai-token-metrics.md:960 (buckets :951)',
  },
  {
    name: 'gen_ai.client.inference.usage.input_tokens',
    kind: 'counter',
    unit: '{token}',
    at: 'gen-ai-token-metrics.md:111',
  },
  {
    name: 'gen_ai.client.inference.usage.output_tokens',
    kind: 'counter',
    unit: '{token}',
    at: 'gen-ai-token-metrics.md:258',
  },
  {
    name: 'gen_ai.client.inference.usage.cache_read.input_tokens',
    kind: 'counter',
    unit: '{token}',
    at: 'gen-ai-token-metrics.md:405',
  },
  {
    name: 'gen_ai.client.inference.usage.cache_write.input_tokens',
    kind: 'counter',
    unit: '{token}',
    at: 'gen-ai-token-metrics.md:550',
  },
  {
    name: 'gen_ai.client.inference.usage.reasoning.output_tokens',
    kind: 'counter',
    unit: '{token}',
    at: 'gen-ai-token-metrics.md:695',
  },
  {
    name: 'gen_ai.invoke_agent.duration',
    kind: 'histogram',
    unit: 's',
    buckets: AGENT_SECONDS,
    at: 'gen-ai-metrics.md:612 (buckets :602)',
  },
  {
    name: 'gen_ai.invoke_agent.inference_calls',
    kind: 'histogram',
    unit: '{inference_call}',
    buckets: CALLS,
    at: 'gen-ai-metrics.md:716 (buckets :706)',
  },
  {
    name: 'gen_ai.invoke_agent.tool_calls',
    kind: 'histogram',
    unit: '{tool_call}',
    buckets: CALLS,
    at: 'gen-ai-metrics.md:809 (buckets :799)',
  },
  {
    name: 'gen_ai.execute_tool.duration',
    kind: 'histogram',
    unit: 's',
    buckets: SECONDS,
    at: 'execute-tool.md:917 (buckets :908)',
  },
]

export type Created = {
  readonly name: string
  readonly kind: 'histogram' | 'counter'
  readonly options: MetricOptions | undefined
}
export type Measurement = {
  readonly name: string
  readonly value: number
  readonly attributes: MetricAttributes | undefined
}

/**
 * A `Meter` that records each histogram and counter created and each `record` and `add`. Any
 * other instrument kind fails the test: lugos creates none.
 */
export function memoryMeter() {
  const created: Created[] = []
  const measurements: Measurement[] = []
  const refuse = (kind: string) => (): never => {
    throw new Error(`lugos created a ${kind}`)
  }
  const observable = (kind: string): Observable => ({
    addCallback: refuse(kind),
    removeCallback: refuse(kind),
  })
  const meter: Meter = {
    createHistogram(name, options): Histogram {
      created.push({ name, kind: 'histogram', options })
      return { record: (value, attributes) => measurements.push({ name, value, attributes }) }
    },
    createCounter(name, options): Counter {
      created.push({ name, kind: 'counter', options })
      return { add: (value, attributes) => measurements.push({ name, value, attributes }) }
    },
    createGauge: refuse('gauge'),
    createUpDownCounter: refuse('up-down counter'),
    createObservableGauge: () => observable('observable gauge'),
    createObservableCounter: () => observable('observable counter'),
    createObservableUpDownCounter: () => observable('observable up-down counter'),
    addBatchObservableCallback: refuse('batch callback'),
    removeBatchObservableCallback: refuse('batch callback'),
  }
  return {
    meter,
    created,
    measurements,
    /** The measurements of the instrument `name`, in order. */
    of: (name: string) => measurements.filter((each) => each.name === name),
  }
}
