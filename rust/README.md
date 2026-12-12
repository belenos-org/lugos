# lugos in Rust

> **Status: pre-alpha, version 0.1.1 on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation (milestone M15): wave 1 (`lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`) and wave 2 (`lugos-hitl`, `lugos-rag`, `lugos-evals`, `lugos-otel`, and the rest of `lugos-testing`), then wave 3 (milestone M18: `lugos-context`, `lugos-models` and `lugos-governance`, [ADR 0021](../docs/decisions/0021-models-context-governance-ports.md)) and wave 4 (milestone M22: `lugos-mcp` and `lugos-a2a`, [ADR 0027](../docs/decisions/0027-rust-protocol-ports.md), which install from this repository until their release) and wave 5 (milestone M23: `lugos-ag-ui` and `lugos-axum`, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md); they install from this repository too). The eleven crates of waves 1 to 3 are published on crates.io since 0.1.1, under the names below (9 December 2026; 0.1.0 is yanked: it required a serde version that was itself yanked).

lugos is a library for building AI agents and agentic systems that are predictable, testable and cheap to run. The TypeScript packages under [`typescript/packages/`](../typescript/packages/) are the reference; this folder is a hand-written, idiomatic Rust implementation of the same behaviour, checked against the reference's tests and fixtures ([`conformance/`](../conformance/), [ADR 0018](../docs/decisions/0018-multi-language-ports.md)).

## The crates

| Crate | Folder | What it holds |
|---|---|---|
| `lugos-core` | [`core/`](core/README.md) | Agents, the tool loop, budgets, cancellation, middleware, approvals and resume, durable runs, the typed event stream and the ports |
| `lugos-testing` | [`testing/`](testing/README.md) | A scripted model, a fixed clock, sequential ids, a seeded generator, record and replay of HTTP exchanges, a transport that refuses the network, canonical JSON, memory stores, a hash embedder, a memory vector port and the port contracts |
| `lugos-provider-http` | [`provider-http/`](provider-http/README.md) | The model port over HTTP: chat completions, Open Responses and Messages, embeddings and transcription; the caller brings the transport |
| `lugos-tools` | [`tools/`](tools/README.md) | `define_tool`, `retrying`, `todo_tool` and `agent_tool` |
| `lugos-hitl` | [`hitl/`](hitl/README.md) | Approval requests, questions to the user, durable runs and their task status, memory run and approval stores |
| `lugos-rag` | [`rag/`](rag/README.md) | Retrieval behind a mandatory filter, abstention, grounded citations, Markdown chunking and indexing |
| `lugos-evals` | [`evals/`](evals/README.md) | Golden-set datasets and reports, thresholds, comparisons, feedback records, built-in scorers and judges |
| `lugos-otel` | [`otel/`](otel/README.md) | Spans and metrics of the GenAI semantic conventions for agent runs, through the caller's tracer and meter |
| `lugos-context` | [`context/`](context/README.md) | Compaction, tool selection and redaction of model requests, as middleware on the `prepare_model` hook (wave 3) |
| `lugos-models` | [`models/`](models/README.md) | Model combinators (fallback, routing, cached replies, rate limiting) and a prompt cache, over the caller's stores and limiters (wave 3) |
| `lugos-governance` | [`governance/`](governance/README.md) | Scoped views of managed stores, erasure by subject, audit wrappers of stores, desks and agents, and stores sealed with AES-256-GCM under the caller's keys (wave 3) |
| `lugos-mcp` | [`mcp/`](mcp/README.md) | Tools of a remote MCP server, over Streamable HTTP and the caller's transport (wave 4, milestone M22, [ADR 0027](../docs/decisions/0027-rust-protocol-ports.md); not published yet) |
| `lugos-a2a` | [`a2a/`](a2a/README.md) | A remote A2A 1.0 agent as one tool, over JSON-RPC and the caller's transport (wave 4, milestone M22, [ADR 0027](../docs/decisions/0027-rust-protocol-ports.md); not published yet) |
| `lugos-ag-ui` | [`ag-ui/`](ag-ui/README.md) | A run as AG-UI 1.0 events, a handler that serves an agent as Server-Sent Events from the caller's web server, and a router that serves several with their approvals (wave 5, milestone M23, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md); not published yet) |
| `lugos-axum` | [`axum/`](axum/README.md) | The same agents, approvals and queue as an `axum::Router`, to nest behind the application's own authentication (wave 5, milestone M23, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md), section 5; not published yet) |

## What is the same, and what is Rust's

- **The behaviour and the JSON forms are the reference's.** Events, messages, tool calls and results, run states and run records serialize with serde to the reference's JSON, so a run interrupted, killed or aborted in Rust resumes in TypeScript or Python and the reverse (the `interop` stage checks it).
- **No async runtime, no HTTP client.** A run is a `futures` `Stream` of `AgentEvent` with an awaitable result, which any executor polls; the tests use `futures::executor::block_on`. Waiting (a retry's sleep, a tool's time limit) and HTTP are the caller's, through `HttpTransport`, `RetryPolicy::sleep` and `timeout_signal`. `HttpTransport` is `lugos-core`'s, re-exported by `lugos-provider-http`, so one transport serves the provider and the MCP and A2A clients; they follow no redirect, and refuse a 3xx only if the transport returns it (`UreqTransport` does).
- **An abort ends the run at once, and lugos never cancels a running tool.** The tool calls still running when a run ends are in `RunHandle::residual()`, a future the caller drives or drops: driving it lets them settle (their outcomes are discarded), and dropping it, or the handle, drops them. Take it before awaiting the result. The protocol clients need nothing more: an MCP tool call and an A2A tool call race their request against the run's signal, so once it has fired, driving the residual drops each request future, and no cancellation is sent to the server or the remote agent (the MCP tool call ends `tool_failed`, an outcome discarded with the others).
- **Images and files.** A run input (`RunInput`) may hold image parts and PDF file parts, inline as base64 or by an `https:` URL that the provider's server fetches (lugos never does), and a tool may return them as tool content (`tool_content`), with the reference's rules, refusals and JSON forms ([`lugos-core`](core/README.md#images-and-files), [`lugos-provider-http`](provider-http/README.md#images-and-files), [ADR 0026](../docs/decisions/0026-media-ports-python-rust.md)). A record holding them resumes in the three languages from this repository's code; the published 0.1.1 predates this port and refuses it ([compatibility](../docs/compatibility.md)). The port changes some signatures (`Agent::run` and the wrappers' `run` take `impl Into<RunInput>`, `RunCase::input` is a `RunInput`): each crate's README lists what breaks since 0.1.1.
- **Evolution.** Enums that will grow and option structs are `#[non_exhaustive]`; option structs implement `Default` or have a `new` taking the fields they cannot do without (`McpOptions::new(url, transport)`, `A2aOptions::new(url, transport)`, `AguiHandlerOptions::new(agent, start, spawn)`), so a caller starts from it and assigns fields.
- **Errors are values.** Fallible functions return `Result<_, LugosError>`, whose `ErrorCode` is stable; nothing panics outside tests.
- The differences that remain are listed with their reasons in [`conformance/divergences.md`](../conformance/divergences.md).

## Install

Take every lugos crate from one source, never some from crates.io and others from this repository: two copies of `lugos-core` are two different crates, whose types (`Tool`, `HttpTransport`, `RunInput`) do not unify, and the build fails with "multiple different versions of crate `lugos_core`". The crates released at 0.1.1 are on crates.io and are added as usual, for example `cargo add lugos-core@0.1.1 lugos-testing@0.1.1`. `lugos-mcp`, `lugos-a2a`, `lugos-ag-ui` and `lugos-axum` are not published yet, and the repository's code is ahead of 0.1.1 ([CHANGELOG](CHANGELOG.md)): to use them, or that code, take every lugos crate from the repository, for example `cargo add --git https://github.com/belenos-org/lugos lugos-core lugos-testing lugos-mcp lugos-a2a lugos-ag-ui lugos-axum`. The crates are versioned together: take the same version of each.

## Example

See [`core/README.md`](core/README.md#example): an agent over the caller's model, run to its result with any executor.

## API surface

Each crate's public API, one line per item, is in [`rust/api/`](api/), generated from rustdoc and checked by `scripts/ci-local.sh rs-check`. Each crate's usage tests (`tests/usage_*.rs`) are complete, offline programs, one per user task.

## Non-goals

- No async runtime, no HTTP client, no OpenTelemetry crate and no validation library: the caller brings them (ADR 0018, sections 6, 7 and 13).
- No background work: a cached model's writes and a prompt cache's revalidations wait for the caller to drive `flush()` and `refresh()` (ADR 0021, section 4).
- No cancellation of a running tool on abort: the run ends at once, and the caller decides what happens to the tool calls in `RunHandle::residual()`.
- No language binding or shared native core: this is a separate implementation of the same specification.
- No Rust port of `@lugos/a2ui`: it keeps its `out-of-scope` row in the Rust parity map until a caller asks ([ADR 0027](../docs/decisions/0027-rust-protocol-ports.md)).
- No web server: `lugos-axum` gives routes to an axum application, whose server and runtime stay the application's, and `lugos-ag-ui` speaks the `HttpRequest` and `HttpResponse` of `lugos-core`, and runs its work in the `spawn` the caller gives.

## Working on it

The rules are in [`AGENTS.md`](AGENTS.md). Every gate runs in pinned containers: `scripts/ci-local.sh rs-check`, `rs-test`, `rs-test-latest`, `rs-pack` and `interop`.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`), as the rest of lugos.
