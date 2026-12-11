# lugos-a2a

> **Status: pre-alpha, not published.** `lugos-a2a` is not on crates.io yet; it installs from this repository until its release. The Rust implementation of `@lugos/a2a` (milestone M22, Rust's wave 4, [ADR 0027](../../docs/decisions/0027-rust-protocol-ports.md)).

## Purpose

`lugos-a2a` uses a remote A2A 1.0 agent from a lugos agent, over JSON-RPC: `connect_a2a` reads the agent's card once and returns the agent as one lugos tool. A completed remote task or a direct reply becomes the tool's value, and a remote task in `INPUT_REQUIRED` becomes an interrupt that a resume answers, in this process or another. The crate has no A2A SDK: it writes the JSON-RPC wire itself, as the reference's SDK client writes it.

- **Explicit connection.** You pass the agent's URL and the `HttpTransport` that reaches it (`lugos_core::HttpTransport`, which `lugos-provider-http` re-exports, so one transport serves the provider and this crate): there is no default agent, no default transport and no environment read. Credentials go in a `headers` callback, read at each request and never written into an error.
- **Read once.** The card is read once; a run never reads it. A card that cannot be read or is not usable is `A2aError::Unavailable` (`a2a_unavailable`); invalid options, a reserved header or an endpoint on an origin you did not list are `A2aError::ConfigInvalid` (`config_invalid`).
- **One tool, one blocking message.** Each tool call sends one blocking `SendMessage` and gives the model the reply as a value. Failures are `tool_failed` results, never panics.
- **Redirects.** A 3xx answer is refused, never followed: the card's is `a2a_unavailable`, a `SendMessage`'s ends the tool call `tool_failed` (D-50). The refusal holds only if your transport returns redirects, as `lugos-provider-http`'s `UreqTransport` does; a transport that follows them hides them, and no crate can tell.
- **Abort.** A tool call races its request against the run's signal: when the signal fires, the request future is dropped, which abandons the request, and nothing more is sent (no `CancelTask`). The run ends at once; a tool call still running is in `RunHandle::residual()`, and dropping that future, or the handle, drops the request too.
- **Response size.** lugos reads each reply whole and sets no size limit: the reply goes to the next model call as the agent sent it. Cap it in your transport, with an `HttpResponse::body` stream that yields an error past your limit; the tool call then ends `tool_failed` and the model receives the short error instead (`tests/unit_response_cap.rs` shows such a transport).
- **URLs.** The agent URL, each `origins` entry and the card's endpoint are read as the WHATWG URL parser reads them, without UTS 46: a scheme other than `http` or `https`, and a host that is not ASCII or has a label beginning `xn--`, are `config_invalid` before any request (D-55).

## Install

Not published yet: `cargo add --git https://github.com/belenos-org/lugos lugos-a2a lugos-core`, so that `lugos-core` comes from the same repository. It needs Rust 1.85 or later and depends on `lugos-core`, `serde_json` and `futures` only, with no async runtime.

## Example

The remote agent here is a short hand-written transport: it answers the card at `/.well-known/agent-card.json`, then one `SendMessage` with a completed task. An application passes its own transport and the agent's real URL.

```rust
use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::{self, StreamExt};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use std::sync::Arc;

/// A remote agent in memory: its card, then a completed task.
struct Remote;

impl HttpTransport for Remote {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body = if request.method == "GET" {
            serde_json::json!({
                "name": "weather",
                "description": "Answers questions about the weather.",
                "supportedInterfaces": [
                    { "url": "https://agent.example/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }
                ],
            })
        } else {
            serde_json::json!({ "jsonrpc": "2.0", "id": 1, "result": { "task": {
                "id": "task-1", "contextId": "ctx-1",
                "status": { "state": "TASK_STATE_COMPLETED" },
                "artifacts": [{ "artifactId": "answer", "parts": [{ "text": "It is sunny." }] }],
            } } })
        };
        let chunk: Result<Vec<u8>, BoxError> = Ok(body.to_string().into_bytes());
        let response = HttpResponse { status: 200, headers: vec![], body: stream::iter([chunk]).boxed() };
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

let mut options = A2aOptions::<()>::new("https://agent.example", Arc::new(Remote));
options.headers = Some(Arc::new(|| vec![("Authorization".to_owned(), "Bearer token".to_owned())]));
let connection = block_on(connect_a2a(options))?;
assert_eq!(connection.tool.spec().name, "weather");
assert_eq!(connection.card.endpoint.url, "https://agent.example/a2a");
// Give `connection.tool` to an agent: each tool call is one SendMessage.
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

The whole surface, one line per item, is [`rust/api/a2a.txt`](../api/a2a.txt). The behaviour is the reference's: see [`@lugos/a2a`](../../typescript/packages/a2a/README.md).

| Item | What it is |
|---|---|
| `connect_a2a(A2aOptions)` | Reads the card once, at `<url path>/.well-known/agent-card.json` with `A2A-Version: 1.0`, selects its first JSON-RPC interface at A2A 1.0 (a patch number ignored), checks its origin, and returns an `A2aConnection` |
| `A2aOptions::new(url, transport)` | Then `headers` (a `Headers` callback, read at each request), `name` (default: the card's), `origins` (other origins the endpoint may be on), `effect` (default `External`), `needs_approval` (a `NeedsApproval` policy) and `max_rounds` (default 10) |
| `A2aConnection` | `tool`, one `Arc<dyn Tool<C>>` whose input is `{ "message": string }`, and `card`, an `A2aCardInfo` with its `A2aEndpoint` and `A2aSkill`s |
| `A2aError` | `Unavailable` or `ConfigInvalid`, with the reference's `code()`, `name()` and `message()` |

## Non-goals

- No A2A server, no streaming, no push notifications, no `CancelTask` and no extended card: lugos sends `SendMessage` alone.
- No other protocol version: A2A 1.0 over JSON-RPC, without fallback.
- No HTTP client, no async runtime and no timer: your transport and executor do the waiting.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
