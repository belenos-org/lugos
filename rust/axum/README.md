# lugos-axum

> **Status: pre-alpha, not published: this crate is not on crates.io yet; it installs from the repository.** The axum counterpart of the plugin of `@lugos/elysia` (milestone M23, wave 5).

## Purpose

`lugos-axum` adds the routes of `lugos-ag-ui` to an axum application: `lugos_router` gives an `axum::Router` that serves agents to AG-UI clients, with their approvals and the queue of a reviewer. The application nests it under a prefix of its choice, behind its own authentication. Every answer, the stream, the order of a resume and what happens when a client leaves are those of `lugos-ag-ui`: this crate holds two routes and nothing of the protocol.

## Install

Not on crates.io yet: `cargo add --git https://github.com/belenos-org/lugos lugos-axum lugos-ag-ui lugos-core`, so that the three come from the same repository, then `cargo add axum` and the async runtime you serve with. It needs Rust 1.85 or later and axum 0.8 (0.8.9 or later). It takes axum without its default features, so it brings no tokio and no server of its own.

## Example

An agent in an axum application, behind its authentication. The example sends one request in process; `futures` and `tower-service` stand for the server.

```rust
use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::{Next, from_fn};
use axum::response::{IntoResponse, Response};
use futures::executor::block_on;
use futures::future::{self, FutureExt};
use futures::stream::{self, BoxStream, StreamExt};
use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext};
use lugos_axum::lugos_router;
use lugos_core::{
    Agent, AgentOptions, Budget, FinishReason, ModelPort, ModelRequest, ModelStreamPart,
    UnifiedFinishReason, define_agent,
};
use std::sync::Arc;
use tower_service::Service;

/// A model written by hand: it always says hello.
struct Greeter;

impl ModelPort for Greeter {
    fn id(&self) -> &str {
        "local:greeter"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let finish_reason = FinishReason { unified: UnifiedFinishReason::Stop, raw: None };
        let hello = ModelStreamPart::TextDelta { delta: "Hello!".to_owned() };
        stream::iter([hello, ModelStreamPart::Finish { finish_reason, usage: None }]).boxed()
    }
}

/// Your authentication: it runs before any hook and before the body is read.
async fn authenticate(request: Request, next: Next) -> Response {
    if request.headers().get("authorization").is_none_or(|sent| sent != "Bearer demo") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}

let mut options = AgentOptions::default();
options.name = "greeter".to_owned();
let greeter: Agent = define_agent(Arc::new(Greeter), Budget::new(2), options)?;

let start = |ctx: AguiStartContext| {
    let last = ctx.body.messages.last().and_then(|last| last.rest["content"].as_str());
    future::ready(Ok(AguiStart::new(last.unwrap_or_default(), ()).into())).boxed()
};
// Under tokio: `|work| { tracker.spawn(work); }`, with a `TaskTracker` (see "Shutdown").
let spawn = |work| {
    std::thread::spawn(|| block_on(work));
};
let mut options = AguiRouterOptions::new(start, spawn);
options.agents.insert("greeter".to_owned(), Arc::new(greeter));
let mut app: Router =
    Router::new().nest("/lugos", lugos_router(options)?.layer(from_fn(authenticate)));
// In production: `axum::serve(listener, app).await`.

let body = r#"{"threadId":"t1","runId":"r1","messages":[{"id":"m1","role":"user","content":"Hi"}]}"#;
let request = Request::post("/lugos/agents/greeter/runs")
    .header("content-type", "application/json")
    .header("authorization", "Bearer demo")
    .body(Body::from(body))?;
let response = block_on(app.call(request))?;
assert_eq!(response.status(), 200);
let events = block_on(to_bytes(response.into_body(), usize::MAX))?;
let events = String::from_utf8(events.to_vec())?;
assert!(events.contains("Hello!") && events.contains("RUN_FINISHED"));
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

- `lugos_router(options)` takes the `AguiRouterOptions` of `lugos-ag-ui` and gives `Result<axum::Router, LugosError>`. Its routes are `POST /agents/{name}/runs`, which starts a run or resumes one, and, with `approvals`, `GET /approvals`, the caller's pending requests as JSON. It fails with `config_invalid` for approvals that miss a hook, for two agents with one name, and for a `prefix` in the options, since `.nest(prefix, ...)` gives one.

**Nesting.** `.nest("/lugos", router)` or `.merge(router)`; an application with a state takes `router.with_state(())`. axum refuses the same route twice, so nest two lugos routers under two prefixes. A hook reads the URL without the prefix, with its query, and the agent's name as the client sent it, still encoded: `a%2Fb` is one name.

**Authentication.** A layer around the router (`axum::middleware::from_fn`) answers before any hook and before the body is read. With `approvals`, the `actor` hook still names the caller of each request: read there a header that your layer wrote, and that it removes or replaces when a client sends it. A hook receives every header, a repeated one once per value, its bytes read as ISO 8859-1.

**What axum answers itself.** 404 for another path, 405 for another method, 413 for a body above its limit, and whatever your layers answer. An unknown agent gets lugos's 404, `Unknown agent.`

**Body limit.** It is axum's `DefaultBodyLimit`, 2 MB unless you change it: `.layer(DefaultBodyLimit::max(64 * 1024))`. The body is read whole before any hook, so a larger one runs nothing. `DefaultBodyLimit::disable()` removes the limit.

**Where the work runs, and when the client leaves.** A request's work runs in the `spawn` of the options, never in axum's future or body. axum drops the response's body when a client leaves: a new run is then aborted, and a resumed run goes on to its end, as in `lugos-ag-ui`.

**Shutdown.** axum's graceful shutdown waits for its connections, not for the work of `spawn`: a resumed run whose client left has no connection any more. Spawn on a `TaskTracker` of `tokio-util`, and once the server has stopped, close the tracker and wait for it, before you close what the runs use.

## Non-goals

- No server, no async runtime, no telemetry and no network call: you choose them.
- No second implementation of the protocol: the mapping, the handler and the approvals live in `lugos-ag-ui`.
- No authentication, no quota and no CORS: your layers and hooks decide.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`). axum and the crates it brings are MIT, Apache-2.0 or BSD-3-Clause.
