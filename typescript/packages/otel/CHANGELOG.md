# @lugos/otel

## 0.9.0

### Minor Changes

- 6384f4f: Add `tracedAgent`, `TraceOptions` and `GEN_AI_SEMCONV`. A traced agent wraps any agent and records OpenTelemetry spans that follow the GenAI semantic conventions v0.1.0 (Development status): `invoke_agent`, `chat {model}` and `execute_tool {tool}`. The spans are derived from the run's events and recorded with the caller's tracer and explicit contexts only. Message content is off by default; `content: 'span'` records it as structured values, which needs `@opentelemetry/api` 1.10 and SDK 3.x. `@opentelemetry/api` `^1.9.0` is a peer dependency.
- f0c4d46: `tracedAgent` takes the caller's identity (ADR 0012, section 5): `agentId` is recorded as `gen_ai.agent.id` on every span, and `runAttributes(options)` adds the caller's attributes to each run's agent span, where lugos's own attributes overwrite any it repeats. Both are off by default; lugos never sets an identity. `TraceOptions` gains a `Context` type parameter.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.

### Patch Changes

- b10c307: Create the `@lugos/mcp` and `@lugos/otel` packages. They export nothing yet; their M6 API follows (ADR 0010).
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
