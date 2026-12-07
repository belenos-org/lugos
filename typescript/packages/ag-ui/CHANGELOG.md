# @lugos/ag-ui

## 0.9.0

### Minor Changes

- 8d9f573: The budget is a mechanism: lugos computes no money (decision G4, ADR 0002 amendment of 2026-11-30). Breaking: `@lugos/core` removes `Budget.maxCost`, `AgentConfig.prices`, the `Money`, `Price` and `PriceTable` types, and `cost` from the `usage` event, `RunResult` and `SerializedRunState`; `@lugos/evals` removes the `costUnder` scorer; `@lugos/ag-ui`'s `CUSTOM lugos.usage` value is `{ usage }` only. `maxSteps`, `maxInputTokens` and `maxOutputTokens` stay. New: `StepContext.usage`, the run's usage so far, so that a `beforeModel` hook applies the caller's own quota or price policy by denying the model call. A reported token count that is not a non-negative integer (negative, fractional, `NaN`, infinite) is no longer trusted: it is charged at its worst case and the usage is marked `estimated`. The provider's documentation no longer calls a model id the key of a price table.
- 312186e: `aguiHandler` honours all its options. `resume` serves a body with `resume` entries: a stored run resumes with the hook's answers, `context` and per-run `model`, detached from the client so that neither the request's signal nor a cancelled body stops it; a `pending` result streams the requests still waiting as an interrupt outcome, and nothing runs. `interrupts` records an interrupted run's requests before anything that depends on them is written, and a client abort never cancels it; without it, or when it fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`. `activities` adds an `ACTIVITY_SNAPSHOT` after an event's own events, and after the recording for interrupts. `AguiPending` gains an optional `runId`, the lugos run id sent in `RUN_STARTED`'s `metadata.lugos.runId`; `AguiActivity` and the new `AguiPendingRequest` are exported from the domain types.
- bfa4a82: First `@lugos/ag-ui` API. `aguiEvents` maps a run's events to AG-UI 1.0 events in a pure fold: the client's `threadId` and `runId` (the lugos run id only in `metadata.lugos.runId`), steps, text messages, tool calls and results exactly as the model receives them, `lugos.usage` and `lugos.discarded` custom events, outcomes `success`, `interrupt` and `cancelled` with `metadata.lugos.stopReason`, fixed `RUN_ERROR` messages, and usage only when no count is estimated. `aguiHandler(options)` serves a new run as Server-Sent Events to any Web-standard server, refuses invalid bodies with 400 before the run, and stops the run when the request aborts or the body is cancelled. Its options type (`agent`, `start`, `resume`, `interrupts`, `activities`) is final; `resume`, `interrupts` and `activities` take effect in the next M3 change.
- 9a0321d: Add conversations to `aguiHandler` (`conversations` store, `AguiStart.conversationId`; a resume never takes an id), `AguiResume.release` (called only when `agent.run` throws on a resume, before the 500), the request context as the `interrupts` hook's second argument, and the elicitation interrupt (`reason: 'elicitation'`, a `responseSchema` describing MCP's `ElicitResult`, the bare form in `metadata.lugos.requestedSchema`).
- 210c590: Durable runs over AG-UI (ADR 0008, section 8). `AguiStart.durable` makes a new run durable: its record is created before `RUN_STARTED` is written. `AguiResume.durable` is the save port a resume runs with. The `resume` hook may return `{ unrecorded: events, runId }` (the new `AguiUnrecorded` type): the handler records those interrupt events through `interrupts` with the request context, exactly as after a run that interrupts, and streams the interrupt outcome; nothing runs. An unknown-outcome request maps to an interrupt with `reason: 'outcome_unknown'`, `toolCallId`, `metadata.lugos.effect` and `metadata.lugos.idempotencyKey`.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.

### Patch Changes

- 69a659e: Create the `@lugos/ag-ui`, `@lugos/a2ui` and `@lugos/elysia` packages. They export nothing yet; their M3 API follows.
- b2575a4: Document that the `carry` of an ask returned with `toolElicitation` reaches no client, and that stores of run state, and raw interrupt events, hold it.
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
