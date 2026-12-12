# Design

The public feature description is in [../features.md](../features.md), and the overview in [../../README.md](../../README.md). This page adds what an implementer needs: build-versus-reuse choices, invariants, the event model, the dependency budget and open design questions.

## Build versus reuse

| Concern | Choice | Reason |
|---|---|---|
| Model port | **Own `ModelPort` interface**, shaped after the `@ai-sdk/provider` language-model specification (types only) | Any provider written against that specification stays pluggable, without installing the `ai` package (which pulls a hosted gateway) |
| Chat and embeddings over an OpenAI-compatible API | Delegate to `@ai-sdk/openai-compatible` **or** write a small adapter on `fetch` and `eventsource-parser`. Decide in M1 with a spike; the default is our own adapter if `@ai-sdk/openai-compatible` brings anything not allowed | `@ai-sdk/openai-compatible` 3.0.96 does not depend on the gateway, but check its dependency tree in CI |
| Audio transcription | **Own adapter** (`fetch`, `FormData`, about 150 lines) | `@ai-sdk/openai-compatible` has no transcription model |
| Schemas | **Standard Schema** (`@standard-schema/spec`, types only). Validators that implement Standard JSON Schema provide the conversion, so no validator is a dependency (ADR 0004) | Validator-agnostic |
| AG-UI | **Reversed by [ADR 0006](../decisions/0006-protocols-and-elysia.md):** reuse `@ag-ui/core` only (types, `EventType`, `PROTOCOL_VERSION`); the SSE framing is written in lugos and `@ag-ui/encoder` is dropped; `@ag-ui/client` is a test-only oracle | `@ag-ui/core` has no dependency; the encoder pulls `zod`, `protobuf` and a `protoc` downloader for one line of framing |
| A2UI | **Reversed by [ADR 0006](../decisions/0006-protocols-and-elysia.md):** lugos's own dependency-free validator over the caller's closed catalogue; `@a2ui/agent` is a test-only oracle, in `*.oracle.test.ts` files | `@a2ui/agent` is correct on the probed cases but defines globals on import, throws instead of returning values and weighs about 41 MB |
| MCP | Reuse `@modelcontextprotocol/sdk`, in a **separate optional package** | It installs express, hono, cors and jose |
| A2A | Reuse `@a2a-js/sdk`, in a separate optional package | Official, Apache-2.0 |
| OpenTelemetry | Only `@opentelemetry/api`. No exporter | Opt-in. The application supplies its tracer |
| SSE parsing | `eventsource-parser` | MIT, no dependencies |

Every reuse is checked in CI. Licences must be in the allow-list. `@ai-sdk/gateway` and `@vercel/*` must not appear anywhere in `bun pm ls --all`.

## Invariants (each must have tests)

1. A run always ends with exactly one `run.finished` or `run.error` event. `stopReason` is one of `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`.
2. Budgets are checked **before** each model call, using the worst case for output tokens, and **after**, using the reported usage, or the worst case of a count that is missing or invalid. A run never starts a model call whose input bound does not fit the input tokens left, or when no output token is left; a reply that reports more than its bound can overrun the output limit once. lugos computes no money: cost caps are the caller's `beforeModel` hooks, which read the usage so far (amended 2026-11-30, [ADR 0002, amendment of 2026-11-30](../decisions/0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)).
3. No content from tools or retrieval is ever placed in the system or developer role. Untrusted content travels in tool-result or user parts only.
4. The retriever's `mandatoryFilter` is AND-combined with any caller or model filter and cannot be removed. Property-based tests cover this.
5. A serialized interrupted run can be resumed in another process and produces the same events as an uninterrupted run would have, given the same model script.
6. With `denyNetwork()` active, the whole test suite passes.
7. Importing any package has no side effects: no network, no timers, no global patching.
8. `typescript/packages/core` contains no `node:*` import (lint rule).

## Event model

`AgentEvent` is the single source of truth. `RunHandle` is an `AsyncIterable<AgentEvent>` plus a `result` promise derived from the same stream.

```ts
type AgentEvent =
  | { type: 'run.started'; runId: string; agent: string; model?: string }
  | { type: 'step.started'; step: number }
  | { type: 'text.delta'; messageId: string; delta: string }
  | { type: 'object.delta'; messageId: string; partial: unknown }
  | { type: 'tool.call'; call: ToolCall }
  | { type: 'tool.result'; result: ToolResult }
  | { type: 'decision'; hook: HookName; decision: Decision }
  | { type: 'interrupt'; request: ApprovalRequest; state: SerializedRunState }
  | { type: 'usage'; usage: Usage }
  | { type: 'run.finished'; stopReason: StopReason; output?: unknown }
  | { type: 'run.error'; error: SerializableError }
```

The request hook (M13, [ADR 0016](../decisions/0016-request-hook-and-context-control.md)) adds no event. Once `beforeModel` proceeds, `transition()` issues a `prepare-model` command; the shell runs each middleware's `prepareModel` in declaration order and feeds the result back as a `prepared` input, which the pure core checks (system messages unchanged, tools the agent's own, else `run.error` `request_invalid`) and budgets before `step.started`. The prepared request is never saved, emitted or stored, and `decision` events never name `prepareModel`. Usage a tool reports (`ctx.reportUsage`) is one more `usage` event, emitted when the tool call settles and before its `tool.result`.

Mapping to AG-UI is done in `@lugos/ag-ui`, never in the core. The mapping table is in [ADR 0006](../decisions/0006-protocols-and-elysia.md), section 3; the AG-UI event names are in [facts.md](facts.md).

## Package boundaries and dependency budget

The machine-readable source of truth for the allowed edges is [`dependency-graph.json`](../../dependency-graph.json), checked by `scripts/check-deps.ts` (ADR 0001, section 7). The table below adds the size targets.

| Package | May depend on | Size target |
|---|---|---|
| `core` | `@standard-schema/spec`, a types-only package declared in `dependencies` so that published declarations resolve | ≤ 2,650 LOC (ADR 0009, amendment of 2026-12-12; 2,420 until then, 2,300 until ADR 0025 §11), no runtime code from dependencies |
| `provider-http` | `core`, `eventsource-parser` | ≤ 1,750 LOC (ADR 0025 §11, M20 tripwire 1,720; 1,650 since ADR 0015; this row read 1,500, behind the 1,550 that `scripts/lib/size.ts` held since ADR 0012) |
| `tools` | `core` only | ≤ 600 LOC (ADR 0016, amendment of 2026-12-03; was 500) |
| `testing` | `core` | ≤ 3,200 LOC (decisions, 12 Dec, M24; 2,500 since ADR 0028 §4, 2,300 since ADR 0017) |
| `rag` | `core` | ≤ 900 LOC |
| `hitl` | `core` | ≤ 1,300 LOC (ADR 0017 and its amendment; was 900 since ADR 0008, amended 2026-12-01) |
| `ag-ui` | `core`, `@ag-ui/core` (ADR 0006) | ≤ 600 LOC |
| `a2ui` | `core` only (ADR 0006) | ≤ 400 LOC |
| `elysia` | `core`, `hitl`, `ag-ui`; `elysia` as a peer (`>=1.4.32 <2`) | ≤ 400 LOC (ADR 0006; was 600 before the HTTP semantics moved to `ag-ui`) |
| `mcp` (M6) | `core`, `hitl` (its form check), `@modelcontextprotocol/client` 2.4.0, pinned (ADR 0010) | ≤ 400 LOC (ADR 0010) |
| `otel` (M6) | `core`; `@opentelemetry/api` as a peer (`^1.9.0`) (ADR 0010) | ≤ 700 LOC (ADR 0025 §11, M20 tripwire 685; 650 since ADR 0017; was 450 since ADR 0015) |
| `a2a` (M7) | `core`, `@a2a-js/sdk` 1.3.0, pinned exactly (ADR 0011); a flat package, as ADR 0006 decides for M3 | ≤ 350 LOC (ADR 0011) |
| `evals` | `core` | ≤ 1,500 LOC (ADR 0014, amended 2026-12-03) |
| `models` (M12) | `core` only; `@lugos/testing` in its tests (ADR 0015) | ≤ 400 LOC (ADR 0015) |
| `context` (M13) | `core` only; `@lugos/testing` in its tests; `runtime/hash.ts` alone uses the ambient `crypto.subtle` (ADR 0016) | ≤ 350 LOC (ADR 0016) |
| `governance` (M14) | `core`, and `hitl` for types only (`import type`); `@lugos/testing` in its tests; `runtime/cipher.ts` alone uses the ambient `crypto` (WebCrypto); no third-party dependency (ADR 0017) | ≤ 1,100 LOC (ADR 0017 and its amendment; was 900) |
| `stores` (M24) | `core` only; `@lugos/testing` in its tests; no third-party dependency: the application brings its database client (ADR 0030) | ≤ 1,300 LOC (ADR 0030 Q6, amended 12 Dec; was 700) |

These are targets. Exceeding one requires a note in the ADR of the milestone. The M20 targets of ADR 0025 §11 (core, `provider-http`, `otel`; `testing` ~~keeps 2,350 with an M20 tripwire at 2,348~~ ~~2,500 with an M20 tripwire at 2,500 since 11 Dec, ADR 0028 §4~~ 3,200 for both since 12 Dec, M24) reach `scripts/lib/size.ts` in the task that first lists a file of the package in the pin window, since FR-LANG0 compares the target of every other package with the pin record; until then `scripts/test/m20-evidence.test.ts` holds them and their tripwires (FR-MED21).

## Language implementations (M15)

TypeScript is the reference implementation. Python and Rust are language implementations of eight of its packages, hand-written and idiomatic, in this repository ([ADR 0018](../decisions/0018-multi-language-ports.md)):

- **The specification is the reference's tests** at the spec pin `d93b935`, counted per reference test file by a parity map (`conformance/parity/python.md`, `rust.md`), which `check-parity` checks. An entry that is not ported has one gap: `ts-only: <why>`, or `divergence D-n`, a row of `conformance/divergences.md` with its reason and decision.
- **Fixtures written by the reference** (`conformance/fixtures/`: canonical JSON, seeded draws, wire types, event sequences, durable run records, and the wave-2 data) are reproduced by each language and compared through their RFC 8785 canonical text, byte for byte.
- **Durable runs interoperate**: a run that one language interrupts, kills or aborts is resumed or recovered by another (`scripts/ci-local.sh interop`).
- **The promises hold per language.** Python has no runtime dependency; its only network code is the standard-library transport, which the caller passes or chooses. Rust has no async runtime and no HTTP client: the caller supplies the transport, the timers and the executor, and the tools still running after an abort are handed to it through `RunHandle::residual()`. The approved Rust crates are `serde`, `serde_json`, `futures`, `regex` and `unicode-normalization`.
- **The reference does not move during M15** (FR-LANG0): no byte changes under `packages/` or `api/*.d.ts`. A defect found in the reference is fixed forward in a later, recorded change that moves the pin.

| Package | Python (`python/`) | Rust (`rust/`) |
|---|---|---|
| `core` | ≤ 3,600 LOC (tripwire 3,550; ADR 0026 §11) | ≤ 4,230 LOC (tripwire 4,230; ADR 0027 §8, amended on 12 Dec) |
| `testing` | ≤ ~~3,050 (2,900)~~ 3,100 (3,100; ADR 0028 §4) | ≤ 3,650 (3,450) |
| `provider-http` | ≤ 2,200 (2,050) | ≤ 2,800 (2,650) |
| `tools` | ≤ 650 (600) | ≤ 850 (780) |
| `hitl` | ≤ 1,900 (1,780) | ≤ 2,300 (2,150) |
| `rag` | ≤ 650 (580) | ≤ 1,000 (950) |
| `evals` | ≤ 2,000 (1,950) | ≤ 2,450 (2,350) |
| `otel` | ≤ 950 (880) | ≤ 1,250 (1,160) |

The targets are the maintainer's (ADR 0018, section 9), held in `SIZE_TARGETS_PY` and `SIZE_TARGETS_RS` (`scripts/lib/size-languages.ts`) and reported by `bun run size`. `mcp`, `a2a`, `ag-ui`, `a2ui`, `elysia`, `models`, `context` and `governance` have no language implementation. The rules for each tree are in `python/AGENTS.md` and `rust/AGENTS.md`.

## Open design questions (decide by ADR when reached)

1. **Parallel tool calls:** a concurrency limit, and the ordering of `tool.result` events (completion order or call order).
2. **Structured output:** support both native JSON-schema mode and tool-forced mode? Which one by default for the Scaleway models?
3. ~~**Cost model:** keep a price table per model in configuration only; do not ship prices in code.~~ Settled on 2026-11-30 (G4): lugos computes no money; prices and cost caps are the caller's, in hooks.
4. **Retries inside the agent loop:** decide where retries live. Proposal: in the provider only. The loop never retries silently.
5. ~~**`Store` for workflow and hitl:** one shared interface or two.~~ Settled by [ADR 0004](../decisions/0004-tools-retrieval-approvals-scorers.md): one port per concern, `ApprovalStore` now, a workflow port in M5. Concurrency is optimistic, through a `version`.
6. **Monorepo tooling:** Bun workspaces, plus build tool choice (`tsc -b` with project references, or `bun build` plus `tsc --emitDeclarationOnly`).
7. **Public API reports:** `api-extractor` or a lighter type-snapshot approach.
