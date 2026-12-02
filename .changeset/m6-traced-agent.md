---
'@lugos/otel': minor
---

Add `tracedAgent`, `TraceOptions` and `GEN_AI_SEMCONV`. A traced agent wraps any agent and records OpenTelemetry spans that follow the GenAI semantic conventions v0.1.0 (Development status): `invoke_agent`, `chat {model}` and `execute_tool {tool}`. The spans are derived from the run's events and recorded with the caller's tracer and explicit contexts only. Message content is off by default; `content: 'span'` records it as structured values, which needs `@opentelemetry/api` 1.10 and SDK 3.x. `@opentelemetry/api` `^1.9.0` is a peer dependency.
