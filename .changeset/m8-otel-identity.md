---
'@lugos/otel': minor
---

`tracedAgent` takes the caller's identity (ADR 0012, section 5): `agentId` is recorded as `gen_ai.agent.id` on every span, and `runAttributes(options)` adds the caller's attributes to each run's agent span, where lugos's own attributes overwrite any it repeats. Both are off by default; lugos never sets an identity. `TraceOptions` gains a `Context` type parameter.
