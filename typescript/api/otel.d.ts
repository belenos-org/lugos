// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/evaluation.d.ts
import type { Redact } from './spans.ts';
/** The fields of a feedback record that the evaluation event reads. */
export type Evaluation = {
    readonly name: string;
    readonly value?: number;
    readonly label?: string;
    readonly explanation?: string;
    readonly error?: string;
    readonly responseId?: string;
};
/** A log-based event: the caller emits it through its own Logs API. */
export type EvaluationEvent = {
    readonly name: 'gen_ai.evaluation.result';
    readonly attributes: {
        readonly [attribute: string]: string | number;
    };
};
/**
 * The `gen_ai.evaluation.result` event of `record`. `error.type` is one of the four not-scored
 * codes, any other value `_OTHER`. With `content: 'event'` the explanation is recorded too, as
 * `redact(explanation, 'assistant')` when `redact` is given (ADR 0020, section 6).
 */
export declare function evaluationEvent(record: Evaluation, options?: {
    readonly content?: 'none' | 'event';
    readonly redact?: Redact;
}): EvaluationEvent;
// domain/metrics.d.ts
import type { AgentEvent } from '@lugos/core';
/** An instrument: a histogram with its bucket advice, or a counter. */
export type Instrument = {
    readonly name: string;
    readonly unit: string;
    readonly buckets?: readonly number[];
};
/** The 14 instruments lugos records. */
export declare const INSTRUMENTS: readonly Instrument[];
type Attributes = Readonly<Record<string, string>>;
export type Measurement = {
    readonly name: string;
    readonly value: number;
    readonly attributes: Attributes;
};
/**
 * The fold of one execution: each call folds one event, observed at `now` in ms, into the
 * measurements to record. Attribute sets: inference and agent, of the values of the `chat` and
 * agent spans, and tool; never a run id, a conversation id or a caller attribute.
 */
export declare function metricFold(): (event: AgentEvent, now: number) => readonly Measurement[];
export {};
// domain/spans.d.ts
import type { AgentEvent, JsonValue, RunInput } from '@lugos/core';
/** The version of the GenAI semantic conventions the spans follow. */
export declare const GEN_AI_SEMCONV = "v0.1.0";
export type Attributes = {
    readonly [key: string]: unknown;
};
/** Where a recorded text comes from: the run's input or output, a tool call or a tool result. */
export type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result';
/** The caller's redaction: `text` with what must not be recorded replaced. Synchronous. */
export type Redact = (text: string, where: RedactWhere) => string;
/**
 * A span operation, keyed `agent`, `chat:<step>` or `tool:<callId>`, at a time in ms. A start
 * names the span and gives its kind; an end tells whether its status is ERROR.
 */
export type SpanOp = {
    readonly key: string;
    readonly attributes: Attributes;
    readonly at: number;
} & ({
    readonly op: 'start';
    readonly name: string;
    readonly kind: 'internal' | 'client';
} | {
    readonly op: 'set';
} | {
    readonly op: 'end';
    readonly failed: boolean;
});
export type TraceState = {
    readonly content: 'none' | 'span';
    readonly input?: RunInput | undefined;
    readonly conversation?: string | undefined;
    /** The caller's agent id, and the caller's attributes of the agent span (ADR 0012, section 5). */
    readonly agentId?: string | undefined;
    readonly runAttributes?: Attributes | undefined;
    /** The caller's prompt, recorded on each `chat` span only. */
    readonly prompt?: {
        readonly name: string;
        readonly version: string;
    } | undefined;
    /** The caller's redaction of recorded content (ADR 0016, section 9). */
    readonly redact?: Redact | undefined;
    /** `gen_ai.agent.name`, `gen_ai.agent.id` and `gen_ai.conversation.id`, on every span. */
    readonly shared: Attributes;
    readonly model?: {
        readonly provider: string;
        readonly name: string;
    };
    /** The keys of the open spans, in the order they started. */
    readonly open: readonly string[];
    readonly chat?: {
        readonly key: string;
        readonly at: number;
        readonly chunked: boolean;
    };
    readonly tokens: {
        readonly input: number;
        readonly output: number;
    };
};
type Step = {
    readonly state: TraceState;
    readonly ops: readonly SpanOp[];
};
/** The state before a run's first event; `input` and `conversation` are the run's. */
export declare function traceState(options: Pick<TraceState, 'content' | 'input' | 'conversation' | 'agentId' | 'runAttributes' | 'prompt' | 'redact'>): TraceState;
/** Folds one event, observed at `now` in ms. */
export declare function spans(state: TraceState, event: AgentEvent, now: number): Step;
/** `provider:model` splits on its first `:`; an id without one is both. */
export declare function split(id: string): {
    provider: string;
    name: string;
};
/** The code of a tool error `{ code, message }`: only codes are recorded, never messages. */
export declare function codeOf(output: JsonValue): string;
export {};
// index.d.ts
export type { Evaluation, EvaluationEvent } from './domain/evaluation.ts';
export { evaluationEvent } from './domain/evaluation.ts';
export type { Redact, RedactWhere } from './domain/spans.ts';
export { GEN_AI_SEMCONV } from './domain/spans.ts';
export type { TraceCarrier } from './runtime/carrier.ts';
export { traceCarrier } from './runtime/carrier.ts';
export type { TraceOptions } from './runtime/traced.ts';
export { tracedAgent } from './runtime/traced.ts';
// runtime/carrier.d.ts
import type { Context as OtelContext, TextMapPropagator } from '@opentelemetry/api';
/**
 * One run's carrier. `headers()` gives what the propagator writes for the run's current span:
 * the open `chat` span, else the agent span; `{}` before the run fills it and after it ends.
 * `set` is `tracedAgent`'s, as it folds each event. One carrier serves one run at a time.
 */
export type TraceCarrier = {
    headers(): Readonly<Record<string, string>>;
    set(context: OtelContext | undefined): void;
};
/** A carrier writing through `propagator`, the caller's, for example a W3C Trace Context one. */
export declare function traceCarrier(propagator: TextMapPropagator): TraceCarrier;
// runtime/clock.d.ts
import type { Clock } from '@lugos/core';
/** The default `Clock`: the system time. The only file of the package that reads it. */
export declare const systemClock: Clock;
// runtime/traced.d.ts
import type { Agent, Clock, RunOptions } from '@lugos/core';
import type { Meter, Context as OtelContext, Tracer } from '@opentelemetry/api';
import { type Redact } from '../domain/spans.ts';
import type { TraceCarrier } from './carrier.ts';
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
    readonly tracer: Tracer;
    readonly clock?: Clock;
    readonly parent?: OtelContext;
    readonly content?: 'none' | 'span';
    readonly agentId?: string;
    readonly prompt?: {
        readonly name: string;
        readonly version: string;
    };
    readonly redact?: Redact;
    readonly meter?: Meter;
    readonly carrier?: (options: RunOptions<Context>) => TraceCarrier | undefined;
    readonly runAttributes?: (options: RunOptions<Context>) => Readonly<Record<string, string | number | boolean>>;
};
/** An agent whose runs record spans of the GenAI semantic conventions, derived from events. */
export declare function tracedAgent<Context, Output>(agent: Agent<Context, Output>, options: TraceOptions<Context>): Agent<Context, Output>;
