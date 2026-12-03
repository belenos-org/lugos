---
"@lugos/otel": minor
---

Trace context on the caller's own requests (M14, ADR 0017, section 9).

- `traceCarrier(propagator)` returns a per-run `TraceCarrier` on the caller's `TextMapPropagator`: `headers()` gives what the propagator writes for the run's current span (the open `chat` span, else the agent span, never a tool span), `{}` before the run fills it and after it ends.
- `TraceOptions` gains `carrier?: (options: RunOptions) => TraceCarrier | undefined`, which picks each run's carrier, for example from its context; `tracedAgent` sets it as it folds each event. The caller's model `headers`, A2A `headers` and MCP `meta` read it. No global context or propagator is read or set; a run made without a carrier is traced as before.
