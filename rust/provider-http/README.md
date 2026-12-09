# lugos-provider-http

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/provider-http` (milestone M15, wave 1).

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

## API surface

The whole surface, one line per item, is [`rust/api/provider-http.txt`](../api/provider-http.txt). In short:

| Item | What it is |
|---|---|
| `http_provider(HttpProviderConfig)`, `HttpProvider` | The provider over one base URL and one transport |
| `HttpProvider::chat`, `responses`, `messages`, `embedding`, `transcription` | The models of each wire format, as core ports |
| `HttpTransport`, `HttpRequest`, `HttpResponse`, `HttpBody` | What the caller implements over its HTTP client; retries wait through its `sleep` |
| `UreqTransport` (feature `ureq`) | An `HttpTransport` over ureq with rustls and the system's root certificates. Each request runs on a thread of its own, so no async runtime is added. Every status is a response, redirects are not followed, no proxy is read from the environment and no `user-agent` is added. `with_timeouts(connect, read)` bounds the waits; a dropped body stops its thread at the next chunk |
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
