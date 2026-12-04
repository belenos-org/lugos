// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/cancellation.test.ts
//!
//! Cancellation and errors. Rust aborts a model call by dropping its stream (divergence D-3), so
//! where the reference checks the model's signal, these tests check that its stream was dropped;
//! a model port cannot throw, so its failures are `error` parts.

mod support;

use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AbortSignal, AgentEvent, BoxError, Budget, Decision, Middleware, ModelPort,
    ModelRequest, ModelStreamPart, RunOptions, SerializableError, StopReason, ToolOutput,
    define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, returning, settings, text, tool, tool_turn};

fn terminal(event: &AgentEvent) -> bool {
    matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
}

fn kinds(events: &[AgentEvent]) -> Vec<String> {
    events
        .iter()
        .map(|event| json!(event)["type"].as_str().unwrap_or_default().to_owned())
        .collect()
}

const ABORTED: AgentEvent =
    AgentEvent::RunFinished { stop_reason: StopReason::Aborted, output: None };

/// Sets its flag when dropped: the stream that holds it was closed.
struct Closed(Arc<AtomicBool>);

impl Drop for Closed {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// Streams one delta, then waits for ever; records when its stream is dropped.
struct StallingModel {
    requests: Mutex<usize>,
    closed: Arc<AtomicBool>,
}

impl ModelPort for StallingModel {
    fn id(&self) -> &str {
        "test:stalling"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        *self.requests.lock().expect("unpoisoned") += 1;
        let closed = Closed(Arc::clone(&self.closed));
        let delta = stream::iter([ModelStreamPart::TextDelta { delta: "Hel".to_owned() }]);
        let stall = stream::once(async move {
            let _closed = closed;
            future::pending::<ModelStreamPart>().await
        });
        delta.chain(stall).boxed()
    }
}

/// Collects a run's events, aborting through `controller` once a text delta arrived.
fn abort_during_stream(model: Arc<dyn ModelPort>) -> Vec<AgentEvent> {
    let controller = AbortController::new();
    let agent = define_agent(model, Budget::new(1), settings::<()>("a")).expect("a valid agent");
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut run = agent.run("Go", options).expect("the run starts");
    let mut events = Vec::new();
    block_on(async {
        while let Some(event) = run.next().await {
            if matches!(event, AgentEvent::TextDelta { .. }) {
                controller.abort();
            }
            events.push(event);
        }
    });
    events
}

/// Runs `stuck` in step 1, aborts once it started, then calls `after_abort`; returns every event,
/// the tool's signal and the model.
fn abort_during_tool(
    settle: impl Fn(AbortSignal) -> BoxFuture<'static, Result<ToolOutput, BoxError>>
    + Send
    + Sync
    + 'static,
    after_abort: impl FnOnce(),
) -> (Vec<AgentEvent>, AbortSignal, Arc<ScriptedModel>) {
    let controller = AbortController::new();
    let (started, signal) = oneshot::channel();
    let started = Mutex::new(Some(started));
    let mut stuck = tool("stuck", move |_, ctx| {
        if let Some(started) = started.lock().expect("unpoisoned").take() {
            started.send(ctx.signal.clone()).ok();
        }
        settle(ctx.signal)
    });
    stuck.spec.description = "Never looks at its signal.".to_owned();
    let model =
        Arc::new(ScriptedModel::new(vec![tool_turn(&[("c1", "stuck", "{}")]), text(&["never"])]));
    let mut options = settings::<()>("a");
    options.tools = vec![stuck.arc()];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let run = agent.run("Go", run_options).expect("the run starts");
    let (events, signal) = block_on(async {
        let abort = async {
            let signal = signal.await.expect("the tool started");
            controller.abort();
            after_abort();
            signal
        };
        futures::future::join(run.collect::<Vec<_>>(), abort).await
    });
    (events, signal, model)
}

/// FR-X1: given an abort during a model stream, during a tool (including one that ignores its
/// signal), or before run, when the signal fires, then the model or tool signal is aborted and the
/// run ends with aborted at once, with nothing after it, and with a signal aborted before run the
/// model is never called
#[test]
fn abort_ends_the_run_at_once() {
    // During a model stream: the model call is aborted by dropping its stream (D-3).
    let closed = Arc::new(AtomicBool::new(false));
    let model = Arc::new(StallingModel { requests: Mutex::new(0), closed: Arc::clone(&closed) });
    let streamed = abort_during_stream(model);
    assert!(closed.load(Ordering::SeqCst));
    assert_eq!(
        kinds(&streamed),
        ["run.started", "step.started", "text.delta", "usage", "run.finished"]
    );
    assert_eq!(streamed.last(), Some(&ABORTED));
    assert_eq!(lugos_core::RunResult::from_events(&streamed).error, None);

    // During a tool that ignores its signal and settles right after the abort: the result is late.
    let (late, settle) = oneshot::channel::<()>();
    let settle = Mutex::new(Some(settle));
    let late = Mutex::new(Some(late));
    let (events, signal, model) = abort_during_tool(
        move |_| {
            let settle = settle.lock().expect("unpoisoned").take();
            async move {
                if let Some(settle) = settle {
                    settle.await.ok();
                }
                Ok(ToolOutput::Value(json!("late")))
            }
            .boxed()
        },
        move || {
            if let Some(late) = late.lock().expect("unpoisoned").take() {
                late.send(()).ok();
            }
        },
    );
    assert!(signal.is_aborted());
    assert_eq!(events.last(), Some(&ABORTED));
    assert!(!events.iter().any(|event| matches!(event, AgentEvent::ToolResult { .. })));
    assert_eq!(model.sent().len(), 1);

    // During a tool that never settles: the run does not wait for it.
    let (never, _, _) = abort_during_tool(|_| future::pending().boxed(), || {});
    assert_eq!(never.last(), Some(&ABORTED));
    // Its events and result are the code fixture's (FR-LANG21).
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/cancellation/abort-during-a-stuck-tool.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    let mut lines: Vec<Value> = never.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": lugos_core::RunResult::from_events(&never) }));
    assert_eq!(lines, expected);

    // During a tool that honours its signal by failing.
    let (honoured, _, _) = abort_during_tool(
        |signal| {
            async move {
                signal.fired().await;
                Err::<ToolOutput, BoxError>("aborted".into())
            }
            .boxed()
        },
        || {},
    );
    assert_eq!(honoured.into_iter().filter(terminal).collect::<Vec<_>>(), [ABORTED]);

    // Before run.
    let before = AbortController::new();
    before.abort();
    let unused = Arc::new(ScriptedModel::new(vec![text(&["never"])]));
    let agent =
        define_agent(unused.clone(), Budget::new(1), settings::<()>("a")).expect("a valid agent");
    let mut options = RunOptions::default();
    options.signal = Some(before.signal());
    let events: Vec<AgentEvent> =
        block_on(agent.run("Go", options).expect("the run starts").collect());
    assert_eq!(unused.sent().len(), 0);
    assert_eq!(
        events,
        [
            AgentEvent::RunStarted {
                run_id: "id-1".to_owned(),
                agent: "a".to_owned(),
                model: Some("test:scripted".to_owned()),
            },
            ABORTED,
        ]
    );
}

/// A model that ignores the abort: it streams a delta, waits for `resume`, then streams another.
struct DeafModel {
    resume: Mutex<Option<oneshot::Receiver<()>>>,
    closed: Arc<AtomicBool>,
}

impl ModelPort for DeafModel {
    fn id(&self) -> &str {
        "test:deaf"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let resume = self.resume.lock().expect("unpoisoned").take();
        let closed = Closed(Arc::clone(&self.closed));
        let first = stream::iter([ModelStreamPart::TextDelta { delta: "Hel".to_owned() }]);
        let rest = stream::once(async move {
            let _closed = closed;
            if let Some(resume) = resume {
                resume.await.ok();
            }
            ModelStreamPart::TextDelta { delta: "lo".to_owned() }
        });
        first.chain(rest).boxed()
    }
}

/// FR-X1: given an abort during a model stream whose port ignores its signal, when the signal
/// fires, then the run ends with aborted at once and the model call is charged
#[test]
fn abort_does_not_wait_for_a_deaf_model() {
    let (resume, waits) = oneshot::channel();
    let closed = Arc::new(AtomicBool::new(false));
    let deaf = Arc::new(DeafModel { resume: Mutex::new(Some(waits)), closed: Arc::clone(&closed) });
    let controller = AbortController::new();
    let agent = define_agent(deaf, Budget::new(1), settings::<()>("a")).expect("a valid agent");
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut run = agent.run("Go", options).expect("the run starts");
    let mut events = Vec::new();
    // At once: the run ends without waiting for anything, so one poll drains it.
    let drained = async {
        while let Some(event) = run.next().await {
            if matches!(event, AgentEvent::TextDelta { .. }) {
                controller.abort();
            }
            events.push(event);
        }
        "ended"
    }
    .now_or_never();
    resume.send(()).ok();
    assert_eq!(drained, Some("ended"));
    assert!(closed.load(Ordering::SeqCst));
    assert_eq!(
        kinds(&events),
        ["run.started", "step.started", "text.delta", "usage", "run.finished"]
    );
    assert_eq!(events.last(), Some(&ABORTED));
}

fn failing_model(parts: Vec<ModelStreamPart>) -> Arc<ScriptedModel> {
    Arc::new(ScriptedModel::new(vec![parts]))
}

fn run_events(model: Arc<dyn ModelPort>) -> Vec<AgentEvent> {
    let agent = define_agent(model, Budget::new(1), settings::<()>("a")).expect("a valid agent");
    block_on(agent.run("Go", RunOptions::default()).expect("the run starts").collect())
}

/// FR-X2: given the model stream fails, when the run handles it, then run.error is emitted with a
/// serializable { name, message, code? }
#[test]
fn a_failed_stream_ends_with_a_serializable_error() {
    let failure = json!({
        "name": "ProviderError",
        "message": "upstream is down",
        "code": "provider_error",
        "status": 503,
        "response": { "headers": { "retry-after": "1" } },
    });
    let part = |error: Value| ModelStreamPart::Error { error, request_sent: None };
    let mid_stream = failing_model(vec![
        ModelStreamPart::TextDelta { delta: "Hel".to_owned() },
        part(failure.clone()),
    ]);
    let thrown = run_events(mid_stream);
    let error = SerializableError {
        name: "ProviderError".to_owned(),
        message: "upstream is down".to_owned(),
        code: Some("provider_error".to_owned()),
    };
    let expected = AgentEvent::RunError { error: error.clone() };
    assert_eq!(thrown.last(), Some(&expected));
    assert_eq!(
        serde_json::to_value(thrown.last()).expect("JSON"),
        json!({ "type": "run.error", "error": { "name": "ProviderError", "message": "upstream is down", "code": "provider_error" } })
    );

    let odd = lugos_core::RunResult::from_events(&run_events(failing_model(vec![part(json!(
        "socket hang up"
    ))])));
    assert_eq!(
        odd.error,
        Some(SerializableError {
            name: "Error".to_owned(),
            message: "socket hang up".to_owned(),
            code: None
        })
    );
    assert_eq!(odd.stop_reason, None);

    let from_part =
        lugos_core::RunResult::from_events(&run_events(failing_model(vec![part(failure)])));
    assert_eq!(from_part.error, Some(error));
}

/// FR-C2: given any scripted scenario (end, max steps, budget, abort, denial, interrupt or model
/// error), when the run completes, then exactly one terminal event is emitted, and it is the last
/// one
#[test]
fn exactly_one_terminal_event_last() {
    let look_turn = || tool_turn(&[("c1", "look", "{}")]);
    let agent_events =
        |turns: Vec<Vec<ModelStreamPart>>, max_steps: u64, max_output: Option<u64>| {
            let mut options = settings::<()>("a");
            options.tools = vec![returning("look", json!("seen")).arc()];
            let mut budget = Budget::new(max_steps);
            budget.max_output_tokens = max_output;
            let agent = define_agent(Arc::new(ScriptedModel::new(turns)), budget, options)
                .expect("a valid agent");
            block_on(
                agent.run("Go", RunOptions::default()).expect("the run starts").collect::<Vec<_>>(),
            )
        };
    let with_middleware =
        |turns: Vec<Vec<ModelStreamPart>>, middleware: Middleware, approval: bool| {
            let mut options = settings::<()>("a");
            let mut look = returning("look", json!("seen"));
            look.needs_approval = approval;
            options.tools = vec![look.arc()];
            options.middleware = vec![middleware];
            let agent = define_agent(Arc::new(ScriptedModel::new(turns)), Budget::new(2), options)
                .expect("a valid agent");
            block_on(
                agent.run("Go", RunOptions::default()).expect("the run starts").collect::<Vec<_>>(),
            )
        };
    let decided = |decision: Decision| -> BoxFuture<'static, Result<Decision, BoxError>> {
        future::ready(Ok(decision)).boxed()
    };
    let mut deny = Middleware::default();
    deny.before_model =
        Some(Arc::new(move |_| decided(Decision::Deny { reason: "no".to_owned() })));
    let mut throwing = Middleware::default();
    throwing.before_model =
        Some(Arc::new(|_| future::ready(Err::<Decision, BoxError>("hook failed".into())).boxed()));
    let interrupt = || Decision::Interrupt { reason: "ask".to_owned() };
    let mut after_model = Middleware::default();
    after_model.after_model = Some(Arc::new(move |_, _| decided(interrupt())));
    let mut after_tool = Middleware::default();
    after_tool.after_tool = Some(Arc::new(move |_, _, _| decided(interrupt())));
    let error_part = ModelStreamPart::Error {
        error: json!({ "name": "Error", "message": "cut" }),
        request_sent: None,
    };
    let before = AbortController::new();
    before.abort();
    let aborted_before = || {
        let agent = define_agent(
            Arc::new(ScriptedModel::new(vec![text(&["ok"])])),
            Budget::new(2),
            settings::<()>("a"),
        )
        .expect("a valid agent");
        let mut options = RunOptions::default();
        options.signal = Some(before.signal());
        block_on(agent.run("Go", options).expect("the run starts").collect::<Vec<_>>())
    };

    let scenarios: Vec<(&str, Vec<AgentEvent>, &str)> = vec![
        ("end", agent_events(vec![text(&["ok"])], 2, None), "end"),
        ("max steps", agent_events(vec![look_turn()], 1, None), "max_steps"),
        ("budget", agent_events(vec![look_turn()], 2, Some(5)), "budget"),
        ("abort before run", aborted_before(), "aborted"),
        (
            "abort during a model stream",
            abort_during_stream(Arc::new(StallingModel {
                requests: Mutex::new(0),
                closed: Arc::default(),
            })),
            "aborted",
        ),
        (
            "abort during a tool",
            abort_during_tool(|_| future::pending().boxed(), || {}).0,
            "aborted",
        ),
        ("denial", with_middleware(vec![text(&["ok"])], deny, false), "denied"),
        (
            "interrupt",
            with_middleware(vec![look_turn()], Middleware::default(), true),
            "interrupted",
        ),
        ("throwing middleware", with_middleware(vec![text(&["ok"])], throwing, false), "error"),
        (
            "interrupt from afterModel",
            with_middleware(vec![text(&["ok"])], after_model, false),
            "error",
        ),
        (
            "interrupt from afterTool",
            with_middleware(vec![look_turn(), text(&["ok"])], after_tool, false),
            "error",
        ),
        ("model error", agent_events(vec![vec![error_part]], 2, None), "error"),
    ];
    for (name, events, expected) in scenarios {
        let terminals = events.iter().filter(|event| terminal(event)).count();
        let reached = match events.last() {
            Some(AgentEvent::RunFinished { stop_reason, .. }) => json!(stop_reason),
            Some(AgentEvent::RunError { .. }) => json!("error"),
            _ => Value::Null,
        };
        assert_eq!((name, terminals, reached), (name, 1, json!(expected)));
    }
}
