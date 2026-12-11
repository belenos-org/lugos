# lugos-provider-http

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/provider-http` (milestone M15, wave 1).

## Purpose

`lugos-provider-http` builds lugos models over HTTP endpoints that speak one of three wire formats (chat completions, Open Responses, Messages), with embeddings and transcription. By default lugos ships no HTTP client: the caller implements `HttpTransport` (`send` and `sleep`) over the client and the runtime of its choice, and the response body is read as it arrives, so a stream of server-sent events is folded while the server writes it. The opt-in feature `ureq` adds `UreqTransport`, a ready transport the caller constructs and passes in (ADR 0022). Credentials are resolved at each request through the caller's callback, never stored.

## Install

On crates.io: `cargo add lugos-provider-http`. With the feature `ureq` for the `UreqTransport`: `cargo add lugos-provider-http --features ureq`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::{self, StreamExt};
use lugos_core::{AgentOptions, BoxError, Budget, RunOptions, define_agent};
use lugos_provider_http::{
    HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, ModelOptions, http_provider,
    resolvable,
};
use std::sync::Arc;

/// Your HTTP client goes here; this one answers every request with one streamed reply.
struct Canned;

impl HttpTransport for Canned {
    fn send(&self, _request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body = concat!(
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hello\"},",
            "\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
        );
        let response = HttpResponse {
            status: 200,
            headers: vec![("content-type".to_owned(), "text/event-stream".to_owned())],
            body: stream::iter([Ok(body.as_bytes().to_vec())]).boxed(),
        };
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

let mut config = HttpProviderConfig::new("https://inference.example.com/v1", Arc::new(Canned));
// Read at each request, from the caller's secret store; a fake value here.
config.api_key = Some(resolvable(|| async { Ok("fake-key".to_owned()) }));
let provider = http_provider(config)?;
let model = provider.chat("example-model", ModelOptions::default())?;

let mut options = AgentOptions::<()>::default();
options.name = "assistant".to_owned();
let agent = define_agent(model, Budget::new(1), options)?;
let result = block_on(agent.run("Hi", RunOptions::default())?.result());
assert_eq!(result.output, Some(serde_json::json!("Hello")));
# Ok::<(), lugos_core::LugosError>(())
```

## Images and files

The core's image parts (PNG, JPEG, GIF, WebP) and file parts (PDF), in a user message or in tool content, map to each format as in the reference ([`@lugos/provider-http`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/provider-http/README.md#images-and-files), [ADR 0025](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0025-multimodal-message-parts.md)), with the same request bodies as canonical JSON, URLs verbatim (`conformance/fixtures/media/requests.json`). An inline part is sent as its base64 `data`, in a data URL (`data:<mediaType>;base64,<data>`) where the format takes one; a URL part is sent as its URL, and **the provider's server fetches it**: that host sees the request, and the adapter never fetches it itself.

| Part | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| Image | `image_url { url }`: the URL or a data URL | `input_image { image_url }`: the URL or a data URL | `image` with a `base64` source (raw base64 and `media_type`) or a `url` source |
| PDF | `file { file_data, filename? }`, a data URL; a PDF by URL is refused | `input_file { file_data, filename? }` (a data URL) or `{ file_url }` | `document` with a `base64` or `url` source, `title` from `filename` |
| Tool content | refused | `function_call_output.output` as a list: an `input_text` holding the output's text, then one item per part | `tool_result.content`: a text block holding the output's text, then one block per part |

**URLs and bytes persist.** The request carries what the run holds, and the run keeps it: a run with inline media writes the bytes in every checkpoint, run record and conversation exchange, and a URL, signed ones included, stays in them as written (see `lugos-core`). Prefer short-lived URLs you can afford to keep.

**Chat Completions refuses what it cannot carry.** A chat `tool` message holds text only, and `file` has no URL form, so a model call with tool content or a PDF by URL is refused before anything is sent: the stream's one `ModelStreamPart::Error` carries a `ProviderError` coded `ProviderErrorCode::MappingUnsupported` (`mapping_unsupported`), status 0, not retryable, with `request_sent: Some(false)`, so the run is not charged and ends with `run.error`. With tool content, the tool has already run, side effects included. Nothing is moved silently to a `user` message. The remedy is yours: a `prepare_model` middleware that sends each tool content result as its JSON `output` alone, or a Responses or Messages endpoint, which carries the image:

```rust
use futures::FutureExt;
use lugos_core::{Message, Middleware, ToolPart, ToolResultKind};
use std::sync::Arc;

/// Each tool content result goes to the model as its JSON output alone.
fn output_only() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(|_, mut request| {
        for message in request.messages.to_mut() {
            let Message::Tool { content } = message else { continue };
            for part in content.iter_mut() {
                let ToolPart::ToolResult(result) = part else { continue };
                if result.kind == ToolResultKind::Content {
                    result.kind = ToolResultKind::Value;
                    result.content = None;
                }
            }
        }
        futures::future::ready(Ok(request)).boxed()
    }));
    middleware
}

let chat_safe = output_only(); // push it into AgentOptions::middleware
assert!(chat_safe.prepare_model.is_some());
```

**Limits are the provider's.** The adapter caps no size. As the reference reads them (10 December 2026, ADR 0025): the Open Responses schema allows an `image_url` of at most 20,971,520 characters and a `file_data` of at most 33,554,432; Chat Completions takes PDF files only; servers set their own byte, page and image-count limits, and answer a request that exceeds them with an HTTP error, coded as for any other failure. Some servers take inline data only: Messages API endpoints on Amazon Bedrock and Google-managed Vertex AI accept base64 sources, not URL sources, so send inline parts there. No part refers to a file stored at the provider (`file_id`).

## Redirects

No redirect is followed: a 3xx answer fails after one request with a `ProviderError` `provider_error` of that status, never retried, whatever its body or `x-should-retry` says, as in the other two languages. `UreqTransport` returns a 3xx as it is, and so must your transport. Give the base URL the endpoint's final URL.

## Time limits

lugos sets no time limit ([ADR 0022](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0022-rust-http-transport.md), amended on 11 December 2026): a model call waits for a silent endpoint until its future is dropped. Two bounds are yours:

- **Each wait**, with the `ureq` feature: `UreqTransport::with_timeouts(Some(connect), Some(read))` bounds the connection and each read of the response head and body. A connection or a head that does not come in time fails the attempt as a network error, a `ProviderError` of status 0, which the provider retries up to `max_retries`; a body that stalls ends the model call with an error part, after the parts already read. `UreqTransport::new()` and `Default` wait for ever: prefer `with_timeouts` outside tests.
- **The whole run**: race the run against your executor's timer and drop it when the deadline passes. lugos has no timer of its own; dropping the run's future, or its stream, ends the model call at once (D-3).

## API surface

The whole surface, one line per item, is [`rust/api/provider-http.txt`](../api/provider-http.txt). In short:

| Item | What it is |
|---|---|
| `http_provider(HttpProviderConfig)`, `HttpProvider` | The provider over one base URL and one transport |
| `HttpProvider::chat`, `responses`, `messages`, `embedding`, `transcription` | The models of each wire format, as core ports |
| `HttpTransport`, `HttpRequest`, `HttpResponse`, `HttpBody` | What the caller implements over its HTTP client; retries wait through its `sleep`. Re-exported from `lugos-core`, so `lugos_core::HttpTransport` is the same trait |
| `UreqTransport` (feature `ureq`) | An `HttpTransport` over ureq with rustls and the system's root certificates. Each request runs on a thread of its own, so no async runtime is added. Every status is a response, redirects are not followed, no proxy is read from the environment and no `user-agent` is added. `new()` and `Default` set no timeout, so a silent endpoint holds a model call until its future is dropped; `with_timeouts(connect, read)` bounds the waits (see [Time limits](#time-limits)); a dropped body stops its thread at the next chunk |
| `ModelOptions`, `ResponsesOptions`, `MessagesOptions`, `CredentialOptions` | Per-model options: credentials, headers, body fields |
| `resolvable`, `Resolvable`, `Supplied`, `HeadersOption`, `BodyOption`, `JsonObject` | Values resolved at each request |
| `ProviderError`, `ProviderErrorCode` | A failed model call, with the reference's stable codes |
| `MaxTokensField` | Which field carries the output limit in chat completions |

The transport pieces `lugos_provider_http::internal` (server-sent events, base64, multipart, base-URL joining, retries) are `#[doc(hidden)]`: reachable for their tests, and not API.

## Non-goals

- No HTTP client or TLS stack unless the caller enables the feature `ureq`, and no async runtime in either case: the transport is the caller's, or one the caller constructs.
- No default endpoint, model or key: every model is built from the caller's base URL and credentials.
- No live calls in the tests: they replay the reference's cassettes in place.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
