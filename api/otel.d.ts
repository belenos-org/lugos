// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/spans.d.ts
import type { AgentEvent } from '@lugos/core';
/** The version of the GenAI semantic conventions the spans follow. */
export declare const GEN_AI_SEMCONV = "v0.1.0";
export type Attributes = {
    readonly [key: string]: unknown;
};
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
    readonly input?: string | undefined;
    readonly conversation?: string | undefined;
    /** `gen_ai.agent.name` and `gen_ai.conversation.id`, set on every span of the run. */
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
export declare function traceState(options: Pick<TraceState, 'content' | 'input' | 'conversation'>): TraceState;
/** Folds one event, observed at `now` in ms. */
export declare function spans(state: TraceState, event: AgentEvent, now: number): Step;
export {};
// index.d.ts
export { GEN_AI_SEMCONV } from './domain/spans.ts';
export type { TraceOptions } from './runtime/traced.ts';
export { tracedAgent } from './runtime/traced.ts';
// runtime/clock.d.ts
import type { Clock } from '@lugos/core';
/** The default `Clock`: the system time. The only file of the package that reads it. */
export declare const systemClock: Clock;
// runtime/traced.d.ts
import type { Agent, Clock } from '@lugos/core';
import type { Context as OtelContext, Tracer } from '@opentelemetry/api';
/**
 * `tracer` is the caller's, from its own provider. `clock` times the spans (default: the system
 * time); `parent` holds the agent span's parent (default: none, a root span); `content: 'span'`
 * records the run's input and output and the tool calls' arguments and results (default
 * `'none'`).
 */
export type TraceOptions = {
    readonly tracer: Tracer;
    readonly clock?: Clock;
    readonly parent?: OtelContext;
    readonly content?: 'none' | 'span';
};
/** An agent whose runs record spans of the GenAI semantic conventions, derived from events. */
export declare function tracedAgent<Context, Output>(agent: Agent<Context, Output>, options: TraceOptions): Agent<Context, Output>;
