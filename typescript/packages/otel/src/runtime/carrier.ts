// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The per-run trace carrier (ADR 0017, section 9): the caller's propagator writes the context
// `tracedAgent` set into a plain object, for the caller's own requests. No global context or
// propagator is read or set.
import type { Context as OtelContext, TextMapPropagator } from '@opentelemetry/api'

/**
 * One run's carrier. `headers()` gives what the propagator writes for the run's current span:
 * the open `chat` span, else the agent span; `{}` before the run fills it and after it ends.
 * `set` is `tracedAgent`'s, as it folds each event. One carrier serves one run at a time.
 */
export type TraceCarrier = {
  headers(): Readonly<Record<string, string>>
  set(context: OtelContext | undefined): void
}

/** A carrier writing through `propagator`, the caller's, for example a W3C Trace Context one. */
export function traceCarrier(propagator: TextMapPropagator): TraceCarrier {
  let current: OtelContext | undefined
  return Object.freeze({
    headers() {
      const headers: Record<string, string> = {}
      if (current === undefined) return headers
      propagator.inject(current, headers, {
        set: (_carrier, key, value) => {
          headers[key] = value
        },
      })
      return headers
    },
    set(context: OtelContext | undefined) {
      current = context
    },
  })
}
