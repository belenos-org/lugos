# lugos-mcp

> **Status: pre-alpha, not published: this crate is not on crates.io yet; it installs from the repository.** The Rust implementation of `@lugos/mcp` (milestone M22, wave 4).

## Purpose

`lugos-mcp` is a client of the Model Context Protocol, revision 2026-07-28 and no other: `connect_mcp` lists an MCP server's tools once and returns them as plain `lugos-core` tools, which any agent runs. It speaks to the server only through the `HttpTransport` the caller passes, so there is no default server and no network call of its own. A tool's effect comes from the server's hints only when the caller trusts the server; otherwise it is `External`. When the server asks for input during a tool call (`input_required`), the call returns a question to the user, which an approved resume answers, so a question survives a process restart in a durable run.

## Install

Not on crates.io yet: `cargo add --git https://github.com/belenos-org/lugos lugos-mcp lugos-core`, so that `lugos-core`, whose `HttpTransport` your transport implements, comes from the same repository. It needs Rust 1.85 or later, and no async runtime. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::{self, StreamExt};
use lugos_core::{BoxError, Effect, HttpRequest, HttpResponse, HttpTransport};
use lugos_mcp::{McpOptions, McpToolInfo, connect_mcp};
use serde_json::{Value, json};
use std::sync::Arc;

/// A server written by hand: it speaks 2026-07-28 and lists one read-only tool.
struct Server;

impl HttpTransport for Server {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        let result = match body["method"].as_str() {
            Some("server/discover") => json!({ "supportedVersions": ["2026-07-28"] }),
            _ => json!({ "tools": [{
                "name": "lookup",
                "description": "Finds a book.",
                "inputSchema": { "type": "object" },
                "annotations": { "readOnlyHint": true },
            }] }),
        };
        let mut result = result.as_object().cloned().unwrap_or_default();
        result.insert("resultType".to_owned(), json!("complete"));
        let answer = json!({ "jsonrpc": "2.0", "id": body["id"], "result": result });
        let chunk: Result<Vec<u8>, BoxError> = Ok(answer.to_string().into_bytes());
        let headers = vec![("content-type".to_owned(), "application/json".to_owned())];
        let response = HttpResponse { status: 200, headers, body: stream::iter([chunk]).boxed() };
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

let mut options = McpOptions::<()>::new("http://books.test/mcp", Arc::new(Server));
options.prefix = "books_".to_owned();
options.trust = Some(Arc::new(|_: &McpToolInfo| true));
let connection = block_on(connect_mcp(options))?;
let tool = &connection.tools[0];
assert_eq!(tool.spec().name, "books_lookup");
assert_eq!(tool.effect(), Effect::Read);
connection.close();
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

- `connect_mcp(McpOptions)` connects to the server at `url` through `transport` and lists its tools once: an `McpConnection` whose `tools` are `Arc<dyn Tool<C>>`, and `close()`, after which a tool call fails without sending anything.
- `McpOptions`: `url`, `transport`, `headers` (read at each request, for credentials), `prefix`, `include`, `trust`, `effects` (a tool's effect by its MCP name, whatever the trust), `needs_approval`, `max_rounds` (the questions one tool call may ask, 10 by default), `ids` (the prefix of each connection's request ids) and `meta` (keys set in `params._meta` of each `tools/call`, such as a trace context).
- `McpToolInfo`: what the server declares about a tool, given to `include`, `trust` and `needs_approval`. `HeadersFn`, `InfoFn`, `ApprovalFn`, `NeedsApproval` and `MetaFn` are the callback types of the options.
- `McpError`: `code()` (`mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28, `config_invalid` for invalid options, URLs or tool names), `name()` and `message()`, with the reference's texts. No error text holds a value `headers` returned.

A redirect is never followed: a 3xx answer is refused only if the transport returns redirects to lugos (`UreqTransport` does; a transport that follows them itself hides them). An abort of the run stops the tool call in flight: its transport future is dropped when the caller drives `RunHandle::residual()`, and dropping the residual, or the handle, drops the request too. A driven tool call then ends `tool_failed`, an outcome the aborted run discards; no cancellation is sent to the server.

**Waiting.** lugos sets no request timeout, and `connect_mcp` takes no signal (D-52): a server that never answers holds the connection, or a tool call, until your transport's wait ends or the future is dropped. Bound each wait in the transport, as `UreqTransport::with_timeouts(connect, read)` of `lugos-provider-http` does (its `new()` waits for ever), and drop the `connect_mcp` future, or the run, at your deadline: lugos has no timer, your transport and executor do the waiting.

**Response size.** lugos reads each response whole and sets no size limit (ADR 0010 leaves a result cap out): a tool result goes to the next model call as the server sent it. Cap it in your transport, with an `HttpResponse::body` stream that yields an error past your limit; the tool call then ends `tool_failed` and the model receives the short error instead (`tests/unit_response_cap.rs` shows such a transport).

The URL must be `http:` or `https:` with an ASCII host. A host that is not ASCII or has an `xn--` label is refused with `config_invalid` before any request (divergence D-55); the URL is sent as the caller wrote it.

## Non-goals

- No MCP server, no stdio transport and no other protocol revision: 2026-07-28 over HTTP only.
- No sampling, roots, resources or prompts: tools only, with form elicitation as the only question.
- No policy: which servers to trust, which tools to keep and which tool calls need approval are the caller's.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
