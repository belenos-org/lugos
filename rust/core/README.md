# lugos-core

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/core` (milestone M15, wave 1).

## Purpose

`lugos-core` holds agents, the tool loop, budgets, cancellation, middleware decisions, approvals and resume, durable runs and the typed event stream. It depends only on the ports it owns, so every model, store and service is an adapter the application constructs and passes in. It runs on any executor: a run is a `futures` `Stream` of `AgentEvent` with an awaitable result, and lugos has no async runtime and no timer.

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-core`. Until then, depend on it by path from this repository.

## Example

```rust
use futures::executor::block_on;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    AgentOptions, Budget, FinishReason, ModelPort, ModelRequest, ModelStreamPart, RunOptions,
    UnifiedFinishReason, define_agent,
};
use std::sync::Arc;

/// Any adapter implementing ModelPort; this one streams a fixed reply.
struct Echo;

impl ModelPort for Echo {
    fn id(&self) -> &str {
        "example:echo"
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let finish = FinishReason { unified: UnifiedFinishReason::Stop, raw: None };
        let parts = vec![
            ModelStreamPart::TextDelta { delta: "Hello".to_owned() },
            ModelStreamPart::Finish { finish_reason: finish, usage: None },
        ];
        stream::iter(parts).boxed()
    }
}

let mut options = AgentOptions::<()>::default();
options.name = "greeter".to_owned();
let agent = define_agent(Arc::new(Echo), Budget::new(1), options)?;

let mut run = agent.run("Hi", RunOptions::default())?;
// The tool calls still running when the run ends: drive this future, or drop it.
let residual = run.residual();
let result = block_on(run.result());
assert_eq!(result.output, Some(serde_json::json!("Hello")));
block_on(residual);
# Ok::<(), lugos_core::LugosError>(())
```

## Aborts and the tool calls still running

An `AbortController`'s signal, passed in `RunOptions::signal`, ends the run with `run.finished` `aborted` at once, even while a tool still runs; a tool sees the same signal in `ToolContext::signal` and may stop on it. lugos never cancels a running tool: the tool calls still running when the run ends are in `RunHandle::residual()`, a future the caller drives or drops. Driving it, on any executor, lets them settle and discards their outcomes; dropping it, or the handle, drops them, so their work stops at its next `.await`. `result()` takes the handle, so take `residual()` first.

## API surface

The whole surface, one line per item, is [`rust/api/core.txt`](../api/core.txt). In short:

| Item | What it is |
|---|---|
| `define_agent(model, budget, AgentOptions<C>)` | Checks the configuration and returns an `Agent<C>`; `C` is the caller's context, `()` by default |
| `Agent::run(input, RunOptions<C>)`, `Agent::resume(&state, approvals, RunOptions<C>)` | Start or resume a run: a `RunHandle` |
| `RunHandle` | A `Stream` of `AgentEvent`, `result()` (a `RunResult`), `residual()` |
| `AgentEvent`, `RunResult`, `StopReason`, `Usage` | The events and the result, with the reference's JSON forms |
| `ModelPort`, `Tool`, `Clock`, `IdGen`, `SavePort`, `RunStore`, `ConversationStore`, `ApprovalStore`, `VectorPort`, `EmbeddingPort`, `TranscriptionPort` | The ports the caller implements |
| `Middleware` | The hooks: `before_model`, `prepare_model`, `after_model`, `before_tool`, `after_tool` |
| `History` | The messages of a request, a prepared request or a step context: shared with the run, not copied at each step. It reads as a slice of `Message` and serializes as a list; build one from a `Vec<Message>` with `.into()`, change one with `to_mut()`, which copies it first when another value shares it |
| `RandomIds` | The default id generator (random version-4 UUIDs) |
| `LugosError`, `ErrorCode` | Errors, with stable codes |
| `json_text(&value)` | A JSON value's text as the reference's `JSON.stringify` writes it: numbers as ECMAScript writes them, array-index keys first; the other keys in the `Value`'s sorted order (divergence D-9) |

The pure state machine `lugos_core::machine` is `#[doc(hidden)]`: reachable for the tests shared with the reference, and not API.

## Non-goals

- No async runtime, no timer, no network: waiting and I/O are the caller's.
- No default model, provider or store, and no string that resolves to a remote service.
- No cancellation of a running tool by lugos (see above).

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
