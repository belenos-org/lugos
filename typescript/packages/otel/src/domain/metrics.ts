// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// GenAI metrics as a second fold over a run's events (ADR 0017, section 8): each event and the
// time it was observed, the same as the spans', give the measurements to record. The runtime
// records them through the caller's `Meter`; this file knows nothing of OpenTelemetry's API.
import type { AgentEvent } from '@lugos/core'
import { codeOf, split } from './spans.ts'

// Instrument names, units and bucket advice of semantic-conventions-genai v0.1.0, copied.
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
const INFERENCE = 'gen_ai.client.inference.'
const DURATION = `${INFERENCE}duration`
const AGENT = 'gen_ai.invoke_agent.'
const TOOL_DURATION = 'gen_ai.execute_tool.duration'

/** An instrument: a histogram with its bucket advice, or a counter. */
export type Instrument = {
  readonly name: string
  readonly unit: string
  readonly buckets?: readonly number[]
}

const histogram = (name: string, unit: string, buckets: readonly number[]) => ({
  name,
  unit,
  buckets,
})
const counter = (name: string) => ({ name: `${INFERENCE}usage.${name}`, unit: '{token}' })

/** The 14 instruments lugos records. */
export const INSTRUMENTS: readonly Instrument[] = [
  histogram(DURATION, 's', SECONDS),
  histogram(`${INFERENCE}time_to_first_chunk`, 's', SECONDS),
  histogram(`${INFERENCE}time_per_output_chunk`, 's', SECONDS),
  histogram(`${INFERENCE}operation.input_tokens`, '{token}', TOKENS),
  histogram(`${INFERENCE}operation.output_tokens`, '{token}', TOKENS),
  ...['input_tokens', 'output_tokens', 'cache_read.input_tokens', 'cache_write.input_tokens'].map(
    counter,
  ),
  counter('reasoning.output_tokens'),
  histogram(`${AGENT}duration`, 's', AGENT_SECONDS),
  histogram(`${AGENT}inference_calls`, '{inference_call}', CALLS),
  histogram(`${AGENT}tool_calls`, '{tool_call}', CALLS),
  histogram(TOOL_DURATION, 's', SECONDS),
]

type Attributes = Readonly<Record<string, string>>
export type Measurement = {
  readonly name: string
  readonly value: number
  readonly attributes: Attributes
}

/** The usage counts and the counters they feed; all but reasoning take the `unknown` modality. */
const COUNTERS = [
  ['inputTokens', 'input_tokens'],
  ['outputTokens', 'output_tokens'],
  ['cachedInputTokens', 'cache_read.input_tokens'],
  ['cacheWriteInputTokens', 'cache_write.input_tokens'],
  ['reasoningTokens', 'reasoning.output_tokens'],
] as const
const UNKNOWN = { 'gen_ai.token.modality': 'unknown' }
/** The run's own failures after a complete reply: the model call itself succeeded. */
const AFTER_REPLY = ['tool_call_missing', 'output_invalid', 'run_store_failed', 'lease_lost']
// A tool name the model made up is refused with one of these codes; `OTHER` replaces it. The
// span fold keeps the same list and value (`REFUSED`, `OTHER_TOOL` in spans.ts), unexported in
// both modules so that they stay out of the package's declarations.
const REFUSED = ['unknown_tool', 'tool_not_offered']
const OTHER = '_OTHER'

/**
 * The fold of one execution: each call folds one event, observed at `now` in ms, into the
 * measurements to record. Attribute sets: inference and agent, of the values of the `chat` and
 * agent spans, and tool; never a run id, a conversation id or a caller attribute.
 */
export function metricFold(): (event: AgentEvent, now: number) => readonly Measurement[] {
  let agent: Attributes = {}
  let inference: Attributes = {}
  let started = 0
  let steps = 0
  let tools = 0
  /** The open model call: when it started and when its last delta arrived. */
  let chat: { at: number; last?: number } | undefined
  /**
   * The model call that just ended, held until the next event. A `run.error` right after it is
   * the model call's own failure, recorded as `error.type` on its duration, when the reply was
   * incomplete, or when its usage is estimated (the core charges a model call that failed before
   * its `finish` with an estimate) and the error is not one the run raises after a complete reply.
   * Exact tokens are recorded whatever follows: the provider counted them.
   */
  let ended: { seconds: number; tokens: readonly Measurement[]; estimated: boolean } | undefined
  /** When each tool call of this execution started, by call id. */
  const calls = new Map<string, number>()
  const measure = (name: string, value: number, attributes = inference) => ({
    name,
    value,
    attributes,
  })
  return (event, now) => {
    // A clock that steps back gives 0, never a negative duration.
    const since = (at: number) => Math.max(0, now - at) / 1000
    const error = event.type === 'run.error' ? (event.error.code ?? event.error.name) : undefined
    const failure = error === undefined ? {} : { 'error.type': error }
    const measurements: Measurement[] = []
    if (ended !== undefined) {
      const failed =
        error === 'model_incomplete' || (ended.estimated && !AFTER_REPLY.includes(error ?? ''))
      measurements.push(measure(DURATION, ended.seconds, { ...inference, ...(failed && failure) }))
      measurements.push(...ended.tokens)
      ended = undefined
    }
    switch (event.type) {
      case 'run.started': {
        const model = event.model === undefined ? undefined : split(event.model)
        const name = model && { 'gen_ai.request.model': model.name }
        const provider = model && { 'gen_ai.provider.name': model.provider }
        agent = {
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.agent.name': event.agent,
          ...name,
        }
        inference = { 'gen_ai.operation.name': 'chat', ...provider, ...name }
        started = now
        break
      }
      case 'step.started':
        steps += 1
        chat = { at: now }
        break
      case 'text.delta':
      case 'object.delta':
        if (chat === undefined) break
        measurements.push(
          chat.last === undefined
            ? measure(`${INFERENCE}time_to_first_chunk`, since(chat.at))
            : measure(`${INFERENCE}time_per_output_chunk`, since(chat.last)),
        )
        chat.last = now
        break
      case 'usage': {
        // Usage reported by a tool is not an inference; an estimate is not a provider's count.
        if (chat === undefined) break
        const { usage } = event
        const counted = COUNTERS.flatMap(([key, name]) => {
          const modality = key === 'reasoningTokens' ? {} : UNKNOWN
          const count = usage[key] ?? 0
          return count > 0
            ? [measure(`${INFERENCE}usage.${name}`, count, { ...inference, ...modality })]
            : []
        })
        const tokens = [
          measure(`${INFERENCE}operation.input_tokens`, usage.inputTokens),
          measure(`${INFERENCE}operation.output_tokens`, usage.outputTokens),
          ...counted,
        ]
        const estimated = usage.estimated === true
        ended = { seconds: since(chat.at), tokens: estimated ? [] : tokens, estimated }
        chat = undefined
        break
      }
      case 'tool.call':
        calls.set(event.call.callId, now)
        break
      case 'tool.result': {
        // A denied call was not executed; a resumed call has no `tool.call` in this execution.
        const { callId, name, kind, output } = event.result
        if (kind === 'denied') break
        tools += 1
        const at = calls.get(callId)
        // A name the model made up is model output: `_OTHER` keeps the series bounded.
        const attributes = {
          'gen_ai.tool.name': kind === 'error' && REFUSED.includes(codeOf(output)) ? OTHER : name,
          'gen_ai.agent.name': agent['gen_ai.agent.name'] ?? '',
          ...(kind === 'error' && { 'error.type': codeOf(output) }),
        }
        if (at !== undefined) measurements.push(measure(TOOL_DURATION, since(at), attributes))
        break
      }
      case 'run.finished':
      case 'run.error':
        // A model call still open ends with the run, as its span does.
        if (chat !== undefined) {
          measurements.push(measure(DURATION, since(chat.at), { ...inference, ...failure }))
        }
        chat = undefined
        measurements.push(
          measure(`${AGENT}duration`, since(started), { ...agent, ...failure }),
          measure(`${AGENT}inference_calls`, steps, agent),
          measure(`${AGENT}tool_calls`, tools, agent),
        )
    }
    return measurements
  }
}
