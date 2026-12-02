# @lugos/tools

## 0.9.0

### Minor Changes

- b8bc402: `@lugos/tools` exports `defineTool`: a core `Tool` from a Standard Schema with JSON Schema support, or `{ schema, validate }`. The model sees the schema's draft-2020-12 input form and `execute` receives the typed, validated input. An optional `output` schema turns an invalid result into an `output_invalid` error result, `timeoutMs` (with an injectable `timeoutSignal`) aborts the tool's signal and returns `tool_timeout`, and `maxResultBytes` replaces a larger result with `{ truncated: true, originalBytes, preview }` that fits the cap. A schema without a JSON Schema form or a `maxResultBytes` below 64 throws `LugosConfigError`.
- c07e7fc: Durable runs, first part. `RunOptions.durable` takes a `SavePort`: the run writes its record at the created, model, reply, interrupt and end save points, and ends with `run.error` `lease_lost` or `run_store_failed`. New types `RunStore`, `RunRecord`, `RunWrite`, `Lease`, `JournalEntry`, `RunEnd`, `Save`, `SavePort`. `SerializedRunState.saved` marks a checkpoint, which resumes only with `durable`. Every tool call gets `ctx.idempotencyKey` (`runId:step:index`). **Breaking:** `ToolContext.idempotencyKey` is required, so code that builds a `ToolContext` by hand must set it. `Tool.idempotent` declares an idempotent tool, and `defineTool` passes `idempotent` through.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.

### Patch Changes

- 2d79fda: Create the `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and `@lugos/evals` packages. They export nothing yet; their M2 API follows.
- b2f37db: Add the answer channel: `AgentConfig.toolChoice` and `endOn` (the end tool's returned value, let through by `afterTool`, ends the run as `output`), tool-only answer mode (no `text.delta`; a reply without tool calls ends with `run.error` code `tool_call_missing`), `streamText` validation, `SerializedRunState.endOutput`, and export `isToolError`. `@lugos/tools` uses `isToolError` to pass coded tool errors through.
- 3cfd00a: Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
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
