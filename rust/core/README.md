# lugos-core

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/core` (milestone M15, wave 1).

## Purpose

`lugos-core` holds agents, the tool loop, budgets, cancellation, middleware decisions, approvals and resume, durable runs and the typed event stream. It depends only on the ports it owns, so every model, store and service is an adapter the application constructs and passes in. It runs on any executor: a run is a `futures` `Stream` of `AgentEvent` with an awaitable result, and lugos has no async runtime and no timer.

## Install

On crates.io: `cargo add lugos-core`. The lugos crates are versioned together: take the same version of each.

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

## Images and files

A run input is a `RunInput`: a text (`&str` and `String` convert into one) or a `Vec<UserPart>` of text, **image parts** (`ImagePart`: PNG, JPEG, GIF or WebP) and **file parts** (`FilePart`: PDF only), each inline as base64 `data` or by an `https:` `url`. A tool gives the model an image or a PDF by returning `tool_content(parts, output)`. The provider adapter maps the parts to its wire format, or refuses what that format cannot carry:

```rust
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream, StreamExt};
use futures::FutureExt;
use lugos_core::{
    AgentOptions, BoxError, Budget, Effect, ErrorCode, FilePart, FinishReason, ImagePart,
    ModelPort, ModelRequest, ModelStreamPart, RunOptions, StopReason, Tool, ToolCall, ToolContext,
    ToolOutput, ToolSpec, UnifiedFinishReason, UserPart, define_agent, tool_content,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

// A 1×1 PNG: `data` is padded base64, without a `data:` prefix.
const PIXEL: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

struct PlotSales;

impl Tool for PlotSales {
    fn spec(&self) -> ToolSpec {
        let schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
        let description = "Plot the monthly sales as a chart.".to_owned();
        ToolSpec { name: "plot_sales".to_owned(), description, input_schema: schema }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(&self, _: Value, _: ToolContext) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let chart = ImagePart { media_type: "image/png".to_owned(), data: Some(PIXEL.to_owned()), url: None };
        // Tool content: inline parts for the model, and a JSON output for every other reader.
        future::ready(Ok(tool_content(vec![UserPart::Image(chart)], json!({ "peak": "June" })))).boxed()
    }
}

/// A scripted model, so that the example runs offline: it asks for the chart, then answers.
#[derive(Default)]
struct Analyst(Mutex<usize>);

impl ModelPort for Analyst {
    fn id(&self) -> &str {
        "example:analyst"
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut calls = self.0.lock().expect("unpoisoned");
        *calls += 1;
        let (part, unified) = if *calls == 1 {
            let call = ToolCall { call_id: "call-1".to_owned(), name: "plot_sales".to_owned(), input: "{}".to_owned() };
            (ModelStreamPart::ToolCall(call), UnifiedFinishReason::ToolCalls)
        } else {
            let delta = "Sales peak in June, as the report says.".to_owned();
            (ModelStreamPart::TextDelta { delta }, UnifiedFinishReason::Stop)
        };
        let finish = FinishReason { unified, raw: None };
        stream::iter([part, ModelStreamPart::Finish { finish_reason: finish, usage: None }]).boxed()
    }
}

let mut options = AgentOptions::<()>::default();
options.name = "analyst".to_owned();
options.tools = vec![Arc::new(PlotSales) as Arc<dyn Tool>];
// Each media part counts 1,500 input tokens in the bound (MEDIA_TOKENS, 2,000, by default).
let mut budget = Budget::new(3);
budget.max_input_tokens = Some(20_000);
budget.media_tokens = Some(1_500);
let analyst = define_agent(Arc::new(Analyst::default()), budget, options)?;

let report = FilePart {
    media_type: "application/pdf".to_owned(),
    filename: Some("report.pdf".to_owned()),
    data: None,
    url: Some("https://files.example.com/report.pdf".to_owned()),
};
let question = vec![
    UserPart::Text { text: "Does the sales chart match the report?".to_owned() },
    UserPart::File(report),
];
let result = block_on(analyst.run(question, RunOptions::default())?.result());
assert_eq!(result.stop_reason, Some(StopReason::End));
assert_eq!(result.output, Some(json!("Sales peak in June, as the report says.")));

// A faulty part is refused before any model call, naming the part and its rule.
let url = Some("http://files.example.com/chart.png".to_owned());
let plain = UserPart::Image(ImagePart { media_type: "image/png".to_owned(), data: None, url });
let Err(refused) = analyst.run(vec![plain], RunOptions::default()) else {
    panic!("an http: URL was accepted")
};
assert_eq!(refused.code, ErrorCode::ConfigInvalid);
assert!(refused.message.contains("run input part 0: url must be an absolute https: URL"));
# Ok::<(), lugos_core::LugosError>(())
```

What to know (the reference's [Images and files](https://github.com/belenos-org/lugos/blob/main/typescript/packages/core/README.md#images-and-files) says the same):

- **A URL is fetched by the provider, never by lugos.** The model call carries the URL, and the provider's server contacts that host. Only absolute `https:` URLs without userinfo (`user:pass@`) are accepted.
- **URLs and bytes persist.** A run with inline media writes the bytes in every checkpoint, run record and conversation exchange, and a URL, signed ones included, stays in them as written; `lugos-evals` cases keep both. `AgentEvent::ToolResult` carries tool content whole. Only OpenTelemetry spans withhold them (`lugos-otel`). Size your stores for it, and prefer short-lived URLs you can afford to keep.
- **Tool content is inline only.** A tool content part with a `url`, a faulty part, or tool content from the end tool gives a `tool_failed` result, and the run goes on. The result is of kind `ToolResultKind::Content`, with `output` (the JSON value) for readers that ignore media, and a durable run journals it as the outcome `SettledOutcome::Attached`.
- **The tool has already run** when an adapter refuses its tool content (Chat Completions does, with `mapping_unsupported`; see `lugos-provider-http` for the remedy).
- **The core checks syntax only:** a non-empty list, a media type of the part's kind (the Rust types hold any string, so an SVG compiles and is refused when the run starts), padded base64 `data` with no `data:` prefix, exactly one of `data` and `url`, a non-empty `filename`. It caps no size and reads no bytes: limits are the provider's, and a size policy is yours, in your code before `run` or in a tool.
- **The input bound is an estimate with media.** Each image or file part counts `Budget::media_tokens` (default `MEDIA_TOKENS`, 2,000) instead of its base64 `data`; `request_byte_length_with(&request, media_tokens)` counts the same. An image can cost more and a long PDF much more, so the bound no longer guarantees `max_input_tokens` for a request with media; the provider's reported usage stays the charge.
- **Older readers.** The published crates 0.1.1 and Python's `lugos-core` 0.1.0 predate this port: they refuse a state or record holding a media part or tool content (it fails closed, it is not dropped), and TypeScript 0.9.x is not promised to read it ([`docs/versioning.md`](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md)).
- **Breaking changes since 0.1.1.** `Agent::run` takes `impl Into<RunInput>`, so a `&str` or a `String` still compiles; `ConversationExchange::input` and `RunConversation::input` are `RunInput`s (`RunInput::Text` for a text); `ToolResult` gains `content`, so a struct literal needs it (`None` for a value or an error); `Budget` gains `media_tokens` and `ToolOutput` the variant `Content`; `ToolResultKind` and `SettledOutcome`, which gain `Content` and `Attached`, are now `#[non_exhaustive]`, so a `match` over them needs a wildcard arm.

## API surface

The whole surface, one line per item, is [`rust/api/core.txt`](../api/core.txt). In short:

| Item | What it is |
|---|---|
| `define_agent(model, budget, AgentOptions<C>)` | Checks the configuration and returns an `Agent<C>`; `C` is the caller's context, `()` by default |
| `Agent::run(input, RunOptions<C>)`, `Agent::resume(&state, approvals, RunOptions<C>)` | Start or resume a run: a `RunHandle` |
| `RunHandle` | A `Stream` of `AgentEvent`, `result()` (a `RunResult`), `residual()` |
| `AgentEvent`, `RunResult`, `StopReason`, `Usage` | The events and the result, with the reference's JSON forms |
| `ModelPort`, `Tool`, `Clock`, `IdGen`, `SavePort`, `RunStore`, `ConversationStore`, `ApprovalStore`, `VectorPort`, `EmbeddingPort`, `TranscriptionPort` | The ports the caller implements |
| `HttpTransport`, `HttpRequest`, `HttpResponse`, `HttpBody` | The HTTP transport the caller implements over the client of its choice (`send` and `sleep`); `lugos-provider-http` re-exports these items, the same ones. lugos follows no redirect, and a 3xx is refused only if the transport returns it |
| `Middleware` | The hooks: `before_model`, `prepare_model`, `after_model`, `before_tool`, `after_tool` |
| `RunInput`, `UserPart`, `ImagePart`, `FilePart`, `tool_content(parts, output)`, `is_tool_content`, `MEDIA_TOKENS`, `request_byte_length_with` | Images and files in the run input and in tool content (see above); `Budget::media_tokens` overrides `MEDIA_TOKENS` |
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
