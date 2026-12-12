# lugos-ag-ui

> **Status: pre-alpha, not published: this crate is not on crates.io yet; it installs from the repository.** The Rust implementation of `@lugos/ag-ui` and of the router of `@lugos/elysia` (milestone M23, wave 5).

## Purpose

`lugos-ag-ui` serves a lugos agent to a page over AG-UI 1.0. `agui_handler` takes a request whose body is a `RunAgentInput` and answers with the run's events as Server-Sent Events; `agui_events` maps the events of a run, live or stored, to AG-UI events. `agui_router` serves several agents by name, records their approval requests at a `lugos-hitl` desk, checks who answers them before it resumes a run, and lists a reviewer's queue. It is for an application that has a web server already: the crate opens no socket, names no web framework and starts no task of its own. Every policy stays yours: `start` says who may run what, the approval hooks say who acts, who may answer and who is asked.

## Install

Not on crates.io yet: `cargo add --git https://github.com/belenos-org/lugos lugos-ag-ui lugos-core`, so that `lugos-core`, whose `HttpRequest` and `HttpResponse` the handler speaks, comes from the same repository. It needs Rust 1.85 or later, and no async runtime. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::executor::block_on;
use futures::future::{self, FutureExt};
use futures::stream::{self, BoxStream, StreamExt};
use lugos_ag_ui::{AguiHandlerOptions, AguiStart, AguiStartContext, agui_handler};
use lugos_core::{
    AbortSignal, Agent, AgentOptions, Budget, HttpRequest, ModelPort, ModelRequest,
    ModelStreamPart, define_agent,
};
use serde_json::json;
use std::sync::Arc;

/// A model written by hand: it always says hello.
struct Greeter;

impl ModelPort for Greeter {
    fn id(&self) -> &str {
        "local:greeter"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let finish = json!({ "type": "finish", "finishReason": { "unified": "stop" } });
        let finish = serde_json::from_value(finish).expect("a finish part");
        let hello = ModelStreamPart::TextDelta { delta: "Hello!".to_owned() };
        stream::iter([hello, finish]).boxed()
    }
}

let mut options = AgentOptions::default();
options.name = "greeter".to_owned();
let agent: Agent = define_agent(Arc::new(Greeter), Budget::new(2), options)?;

// `start` decides who runs what: here, the last message is the run's input.
let start = |ctx: AguiStartContext| {
    let last = ctx.body.messages.last().and_then(|last| last.rest["content"].as_str());
    future::ready(Ok(AguiStart::new(last.unwrap_or_default(), ()).into())).boxed()
};
// Under tokio: `|work| { tokio::spawn(work); }`.
let spawn = |work| {
    std::thread::spawn(|| block_on(work));
};
let handle = agui_handler(AguiHandlerOptions::new(agent, start, spawn));

let message = json!({ "id": "m1", "role": "user", "content": "Good morning." });
let body = json!({ "threadId": "thread-1", "runId": "run-1", "messages": [message] });
let request = HttpRequest {
    method: "POST".to_owned(),
    url: "http://localhost/agents/greeter/runs".to_owned(),
    headers: vec![("content-type".to_owned(), "application/json".to_owned())],
    body: body.to_string().into_bytes(),
};
let response = block_on(handle(request, AbortSignal::default()));
assert_eq!(response.status, 200);
let frames: Vec<Vec<u8>> = block_on(response.body.map(|frame| frame.unwrap_or_default()).collect());
let text = String::from_utf8(frames.concat())?;
assert!(text.contains("TEXT_MESSAGE_CONTENT") && text.contains("RUN_FINISHED"));
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

- `agui_handler(AguiHandlerOptions)` gives a `Serve`: a function of an `HttpRequest` and an `AbortSignal` to a future of an `HttpResponse`. A web framework's adapter turns its own request and response into those.
- `AguiHandlerOptions::new(agent, start, spawn)`, then the optional `resume`, `interrupts`, `activities` and `conversations`. The hooks have the types `StartFn`, `ResumeFn`, `InterruptsFn`, `ActivitiesFn` and `SpawnFn`.
- `start` sees an `AguiStartContext` and returns `AguiStarted`: an `AguiStart` (the input, your context, a per-run model, a conversation id, a save port) or a response of yours.
- `resume` sees an `AguiRequestContext` and returns `AguiResumed`: an `AguiResume` (the stored state, the answers, and a `ReleaseFn` that gives the claim back), an `AguiPending` of `AguiPendingRequest`s, an `AguiUnrecorded`, or a response of yours.
- `interrupts` records the requests of a paused run and returns `RecordedInterrupts`, their expiries by request id. If it is absent or fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`.
- `agui_router(AguiRouterOptions)` gives a `Serve` too, or a `config_invalid` error. It answers `POST {prefix}/agents/{name}/runs` and, with `approvals`, `GET {prefix}/approvals`, the actor's pending requests as JSON.
- `AguiRouterOptions::new(start, spawn)`, then `agents` (route name to agent), and the optional `approvals`, `activities`, `conversations` and `prefix`.
- `AguiApprovals::new(desk)`, then the required hooks `actor` (`ActorFn`, gives an `AguiActor`), `can_answer` (`CanAnswerFn`) and `assign` (`AssignFn`, sees an `AguiAssignContext`), and the optional `on_refusal` (`OnRefusalFn`, sees an `AguiRefusal`).
- `AguiDesk` is what the router asks of a desk. `ApprovalDesk` of `lugos-hitl` is one; implement it over a wrapper, such as a desk with a rule of your own or `AuditedDesk` of `lugos-governance`.
- `activities` may return an `AguiActivity` for an event, sent as an `ACTIVITY_SNAPSHOT` after it.
- `agui_events(events, thread_id, run_id, interrupts)` is pure. `AguiEvent`, `AguiInterrupt`, `RunFinishedOutcome` and `TokenUsage` are the protocol's events, which serde reads and writes; `AguiRunInput`, `AguiMessage`, `AguiResumeEntry` and `AguiResumeStatus` are the checked body.
- `RunnableAgent` is what the handler asks of an agent. `Agent` is one; implement it, with `AguiRun`, to serve a wrapper.

**Answers before a run.** A content type other than `application/json` gets 415, an invalid body 400, a hook that fails 500 with a fixed text. A response a hook returns is sent as is. Once the run starts, everything is an event, and no event carries an error's own message.

**A router that fails closed.** `agui_router` refuses approvals that miss `actor`, `can_answer` or `assign`, and two agents with one name. Without `approvals`, a run that interrupts ends with `interrupt_not_recorded`, a resume gets 400, and there is no queue.

**The resume order.** The router resolves the actor, reads the records, refuses a run of another agent (404), checks the entries (400, 403 for a question answered by another than its asker, 404, 409), asks `can_answer` for each, then calls `start`. Only then does it write the answers, claim the run and resume it. A refused resume writes nothing and runs nothing. While some requests are still open, the answer lists them and the run waits; a request past its time to live resumes as denied. If the run cannot start, the claim is given back, and the same resume works again.

**Names in paths.** The router reads the agent's name from the request's URL, still percent-encoded, and decodes it once: `%2F` stays `%2F`, and a name with a malformed or non-UTF-8 escape is unknown (404). Give it the URL as it came, not a path that a framework has decoded.

**Where the work runs.** A request's whole work (the hooks, the claim, the run) goes to `spawn` at once, and its frames go to the response through an unbounded channel, so no reader holds a run back. The returned future and the response's body run nothing. A `spawn` that drops its work serves nothing: the request gets 500.

**When the client leaves.** Dropping the response or its body, or firing the signal, aborts a new run: its tools see the abort, and its record ends aborted. A resumed run goes on to its end, since an approved tool must not be left half done. The tool calls still running when a run ends are driven to their end through the run's residual (`RunHandle::residual()`), inside the same spawned work.

**Shutdown.** Work that you do not wait for is lost when the process exits. Before your server shuts down, stop taking requests, then wait for what `spawn` started: `tokio::spawn` gives a handle for each, and a `TaskTracker` waits for all of them. Fire each request's signal to stop the new runs first.

**Panics.** lugos does not panic. If a hook or a tool of yours does, the work ends there: the request gets 500 if no response was sent, or else the stream closes with no terminal event, which a client reads as a failed run. A run claimed by then stays claimed until its lease expires.

**An audited agent.** `AuditedAgent` of `lugos-governance` is a type of its own (divergence D-38) and does not implement `RunnableAgent`. A wrapper can implement it, but its run handle hands over no residual: the tool calls still running when such a run ends are dropped with it.

**Limits.** The handler receives a body that your server has read: cap its size there. A body that is not UTF-8, starts with a byte-order mark, holds half of a surrogate pair (`"\ud800"`) or nests deeper than 128 levels gets 400, where the TypeScript and Python handlers read the second and the third.

## Non-goals

- No server and no framework: an adapter calls the handler or the router, whose two routes are plain functions of a request. `lugos-axum` is the adapter for axum.
- No authentication, no quota and no CORS: `start`, your hooks and your server decide.
- No AG-UI client, and no protocol version other than 1.0.
- No store: the approval, run and conversation stores are yours.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
