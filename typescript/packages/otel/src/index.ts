// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/otel. Only what this file exports is public.

export type { Evaluation, EvaluationEvent } from './domain/evaluation.ts'
export { evaluationEvent } from './domain/evaluation.ts'
export type { Redact, RedactWhere } from './domain/spans.ts'
export { GEN_AI_SEMCONV } from './domain/spans.ts'
export type { TraceCarrier } from './runtime/carrier.ts'
export { traceCarrier } from './runtime/carrier.ts'
export type { TraceOptions } from './runtime/traced.ts'
export { tracedAgent } from './runtime/traced.ts'
