// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The hand-written W3C Trace Context propagator of M14 (ADR 0017, sections 9 and 15): a double of
// OpenTelemetry's `TextMapPropagator`, by the rule the maintainer set for the `Meter` (no new
// dependency, dev included). It writes `traceparent` (W3C Trace Context Level 1, version `00`)
// and `tracestate` when the span context has one, and never reads a global.
import { isSpanContextValid, type TextMapPropagator, trace } from '@opentelemetry/api'

export function w3cPropagator(): TextMapPropagator {
  return {
    inject(context, carrier, setter) {
      const span = trace.getSpanContext(context)
      if (span === undefined || !isSpanContextValid(span)) return
      const flags = (span.traceFlags & 0xff).toString(16).padStart(2, '0')
      setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-${flags}`)
      const state = span.traceState?.serialize()
      if (state) setter.set(carrier, 'tracestate', state)
    },
    extract: (context) => context,
    fields: () => ['traceparent', 'tracestate'],
  }
}

/** The fields of a `traceparent` value, or `undefined` when there is none. */
export function traceparent(headers: Readonly<Record<string, string>>) {
  const value = headers.traceparent
  if (value === undefined) return undefined
  const [version, traceId, parentId, flags] = value.split('-')
  return { version, traceId, parentId, flags }
}
