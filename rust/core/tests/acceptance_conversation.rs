// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/conversation.test.ts
//!
//! Conversations (ADR 0007, section 3): history from the store only, appended as the commit point.
//! The reference's output schema that transforms its answer into a `Date` is a check that returns
//! another JSON value here: the store still holds the answer before the transform. A Rust model
//! port cannot throw: its failure is an `error` part.

mod support;

use futures::executor::block_on;
use futures::future;
use futures::stream::BoxStream;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, Agent, AgentEvent, ApprovalAnswer, Approvals, Budget, Conversation,
    ConversationExchange, ConversationStore, Decision, ErrorCode, Middleware, ModelPort,
    ModelRequest, ModelStreamPart, OutputSchema, RunOptions, RunResult, SerializedRunState,
    StopReason, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::conversation_store::{Fail, StoreCall, StoreDouble, conversation_store};
use support::{ScriptedModel, object, returning, settings, text, tool_turn};

type Turns = Vec<Vec<ModelStreamPart>>;

fn tool(name: &str, needs_approval: bool) -> Arc<dyn lugos_core::Tool> {
    let mut made = returning::<()>(name, json!({ "card": format!("{name} card") }));
    made.needs_approval = needs_approval;
    made.arc()
}

/// A text agent with instructions over a scripted model and the given tools.
fn chat(
    turns: Turns,
    tools: Vec<Arc<dyn lugos_core::Tool>>,
    max_steps: u64,
) -> (Agent, Arc<ScriptedModel>) {
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings::<()>("chat");
    options.instructions = Some("Be brief.".to_owned());
    options.tools = tools;
    let agent =
        define_agent(model.clone(), Budget::new(max_steps), options).expect("a valid agent");
    (agent, model)
}

fn said(role: &str, value: &str) -> Value {
    json!({ "role": role, "content": [{ "type": "text", "text": value }] })
}

fn run_id_of(events: &[AgentEvent]) -> String {
    match &events[0] {
        AgentEvent::RunStarted { run_id, .. } => run_id.clone(),
        _ => panic!("no run.started"),
    }
}

fn with(store: &Arc<StoreDouble>, id: Option<&str>) -> RunOptions {
    let mut options = RunOptions::default();
    let store: Arc<dyn ConversationStore> = store.clone();
    options.conversation = Some(Conversation::new(store, id.map(str::to_owned)));
    options
}

fn collect(agent: &Agent, input: &str, options: RunOptions) -> Vec<AgentEvent> {
    block_on(agent.run(input, options).expect("the run starts").collect())
}

fn result(agent: &Agent, input: &str, options: RunOptions) -> RunResult {
    block_on(agent.run(input, options).expect("the run starts").result())
}

fn exchange(run_id: &str, input: &str, output: Value) -> ConversationExchange {
    ConversationExchange { run_id: run_id.to_owned(), input: input.into(), output }
}

fn approved(state: &SerializedRunState) -> Approvals {
    let request_id = state.approvals[0].request_id.clone();
    [(request_id, ApprovalAnswer::Approved { input: None, content: None })].into()
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-CV1: given an agent with instructions and a conversation store, a text run, an endOn run with
/// a JSON object output and an output schema that transforms into a Date, when a second run of the
/// same conversation starts, then its first request holds the system message, the stored exchanges
/// as user and assistant messages and the new input, and the store holds each run input and
/// output, JSON values before any transform
#[test]
fn second_run_of_a_conversation() {
    let store = Arc::new(conversation_store());
    let (agent, model) = chat(vec![text(&["O1"]), text(&["O2"])], vec![], 4);
    let first = collect(&agent, "Q1", with(&store, Some("c1")));
    let second = collect(&agent, "Q2", with(&store, Some("c1")));
    assert_eq!(
        json!(model.sent()[1].messages),
        json!([
            { "role": "system", "content": "Be brief." },
            said("user", "Q1"),
            said("assistant", "O1"),
            said("user", "Q2"),
        ])
    );
    assert_eq!(
        store.held("c1"),
        [
            exchange(&run_id_of(&first), "Q1", json!("O1")),
            exchange(&run_id_of(&second), "Q2", json!("O2")),
        ]
    );
    assert_ne!(run_id_of(&second), run_id_of(&first));
    // The two runs' events and the last result are the code fixture's (FR-LANG21).
    let mut lines: Vec<Value> = first.iter().chain(&second).map(|event| json!(event)).collect();
    lines.push(json!({ "result": RunResult::from_events(&second) }));
    assert_eq!(lines, fixture("conversation/second-run-of-a-conversation.jsonl"));

    let card = json!({ "title": "Ada", "year": 1843 });
    let end_model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("a1", "answer", &card.to_string())]),
        tool_turn(&[("a2", "answer", "{}")]),
    ]));
    let answer = support::tool::<(), _>("answer", |input, _| {
        future::ready(Ok(lugos_core::ToolOutput::Value(input))).boxed()
    });
    let mut options = settings::<()>("ender");
    options.tools = vec![answer.arc()];
    options.end_on = Some("answer".to_owned());
    let ender = define_agent(end_model.clone(), Budget::new(2), options).expect("a valid agent");
    let end_store = Arc::new(conversation_store());
    result(&ender, "Who?", with(&end_store, Some("c2")));
    result(&ender, "And?", with(&end_store, Some("c2")));
    assert_eq!(end_store.held("c2")[0].output, card);
    assert_eq!(
        json!(end_model.sent()[1].messages[..2]),
        json!([said("user", "Who?"), said("assistant", &card.to_string())])
    );

    // The check transforms the answer; the store keeps the JSON value before the transform.
    let date_store = Arc::new(conversation_store());
    let mut options = settings::<()>("dater");
    options.output =
        Some(OutputSchema::new(object(json!({ "type": "object" })), |value| {
            match value["at"].as_str() {
                Some(at) => Ok(json!({ "date": at.split('T').next() })),
                None => Err(vec!["not a date".to_owned()]),
            }
        }));
    let dater = define_agent(
        Arc::new(ScriptedModel::new(vec![text(&["{\"at\":\"2026-11-30T00:00:00.000Z\"}"])])),
        Budget::new(1),
        options,
    )
    .expect("a valid agent");
    let dated = result(&dater, "When?", with(&date_store, Some("c3")));
    assert_eq!(dated.output, Some(json!({ "date": "2026-11-30" })));
    assert_eq!(date_store.held("c3")[0].output, json!({ "at": "2026-11-30T00:00:00.000Z" }));
}

/// A model that logs each model call into `log`.
struct Counting(Arc<ScriptedModel>, Arc<Mutex<Vec<String>>>);

impl ModelPort for Counting {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.1.lock().expect("unpoisoned").push("model".to_owned());
        self.0.stream(request)
    }
}

/// FR-CV2: given runs with a conversation that end denied, aborted, max_steps, budget, run.error or
/// interrupted then resumed, and runs aborted during or before their append, when they finish, then
/// only runs ending with end append, the resume appends under the original id after one load, an
/// abort during the append still ends with end and an abort before it ends with aborted and no
/// append
#[test]
fn only_runs_that_end_append() {
    let store = Arc::new(conversation_store());
    let mut deny = Middleware::default();
    deny.before_model =
        Some(Arc::new(|_| future::ready(Ok(Decision::Deny { reason: "no".to_owned() })).boxed()));
    let mut options = settings::<()>("denier");
    options.middleware = vec![deny];
    let denying = define_agent(Arc::new(ScriptedModel::new(vec![])), Budget::new(1), options)
        .expect("a valid agent");
    let aborted = AbortController::new();
    aborted.abort();
    let mut pre_aborted = with(&store, Some("c1"));
    pre_aborted.signal = Some(aborted.signal());
    let mut tight_budget = Budget::new(1);
    tight_budget.max_input_tokens = Some(1);
    let tight = define_agent(Arc::new(ScriptedModel::new(vec![])), tight_budget, settings("tight"))
        .expect("a valid agent");
    let failing = vec![vec![ModelStreamPart::Error {
        error: json!({ "name": "Error", "message": "down" }),
        request_sent: None,
    }]];
    let ends = [
        result(&denying, "Q", with(&store, Some("c1"))),
        result(&chat(vec![], vec![], 4).0, "Q", pre_aborted),
        result(
            &chat(vec![tool_turn(&[("t1", "look", "{}")])], vec![tool("look", false)], 1).0,
            "Q",
            with(&store, Some("c1")),
        ),
        result(&tight, "Q", with(&store, Some("c1"))),
        result(&chat(failing, vec![], 4).0, "Q", with(&store, Some("c1"))),
    ];
    let reasons: Vec<Value> = ends
        .iter()
        .map(|end| match (&end.stop_reason, &end.error) {
            (Some(reason), _) => json!(reason),
            (None, Some(error)) => json!(error.name),
            _ => Value::Null,
        })
        .collect();
    assert_eq!(
        reasons,
        [json!("denied"), json!("aborted"), json!("max_steps"), json!("budget"), json!("Error")]
    );
    assert!(store.exchanges.lock().expect("unpoisoned").is_empty());

    let log = Arc::new(Mutex::new(Vec::new()));
    let resumable = Arc::new(StoreDouble { log: Some(Arc::clone(&log)), ..StoreDouble::default() });
    let (agent, model) = chat(
        vec![tool_turn(&[("p1", "publish", "{}")]), text(&["Published."])],
        vec![tool("publish", true)],
        4,
    );
    let counting: Arc<dyn ModelPort> = Arc::new(Counting(model, Arc::clone(&log)));
    let mut options = with(&resumable, Some("c9"));
    options.model = Some(Arc::clone(&counting));
    let paused = result(&agent, "Publish.", options);
    assert_eq!(paused.stop_reason, Some(StopReason::Interrupted));
    assert!(resumable.exchanges.lock().expect("unpoisoned").is_empty());
    let state: SerializedRunState =
        serde_json::from_value(json!(paused.state)).expect("the state round-trips");
    let mut options = with(&resumable, None);
    options.model = Some(counting);
    let resumed = block_on(
        agent.resume(&state, approved(&state), options).expect("the run resumes").result(),
    );
    assert_eq!(resumed.stop_reason, Some(StopReason::End));
    assert_eq!(resumable.held("c9"), [exchange(&state.run_id, "Publish.", json!("Published."))]);
    assert_eq!(*log.lock().expect("unpoisoned"), ["load", "model", "model", "append"]);

    let controller = Arc::new(AbortController::new());
    let aborting = Arc::clone(&controller);
    let slow = Arc::new(StoreDouble {
        before_append: Some(Box::new(move || {
            aborting.abort();
            future::ready(()).boxed()
        })),
        ..StoreDouble::default()
    });
    let mut options = with(&slow, Some("c4"));
    options.signal = Some(controller.signal());
    let during = collect(&chat(vec![text(&["Kept."])], vec![], 4).0, "Q", options);
    assert_eq!(
        during.last(),
        Some(&AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(json!("Kept."))
        })
    );
    assert_eq!(slow.held("c4").len(), 1);

    let early = AbortController::new();
    let untouched = Arc::new(conversation_store());
    let mut options = with(&untouched, Some("c5"));
    options.signal = Some(early.signal());
    let mut run =
        chat(vec![text(&["Lost."])], vec![], 4).0.run("Q", options).expect("the run starts");
    let mut before = Vec::new();
    block_on(async {
        while let Some(event) = run.next().await {
            // The model call is over and the append is issued in the same transition as this event.
            let usage = matches!(event, AgentEvent::Usage { .. });
            before.push(event);
            if usage {
                early.abort();
            }
        }
    });
    assert_eq!(
        before.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Aborted, output: None })
    );
    let methods: Vec<&str> = untouched
        .calls()
        .iter()
        .map(|call| match call {
            StoreCall::Load { .. } => "load",
            StoreCall::Append { .. } => "append",
        })
        .collect();
    assert_eq!(methods, ["load"]);
}

/// FR-CV3: given a new run with a conversation and no or an empty id, a resume of a conversation run
/// without a conversation or with another id, and a run without a conversation resumed with a
/// store, when run is called, then the first four throw LugosConfigError with no store call and the
/// last resumes normally with no store call
#[test]
fn conversation_configuration() {
    let store = Arc::new(conversation_store());
    let (agent, _) = chat(vec![text(&["Hi."])], vec![], 4);
    let refused = |run: Result<_, lugos_core::LugosError>| match run {
        Err(error) => assert_eq!(error.code, ErrorCode::ConfigInvalid),
        Ok(_) => panic!("accepted"),
    };
    refused(agent.run("Q", with(&store, None)));
    refused(agent.run("Q", with(&store, Some(""))));

    let approval = || vec![tool_turn(&[("p1", "publish", "{}")]), text(&["Done."])];
    let (first, _) = chat(approval(), vec![tool("publish", true)], 4);
    let paused = result(&first, "Publish.", with(&Arc::new(conversation_store()), Some("c1")));
    let state = paused.state.expect("an interrupted run carries its state");
    refused(first.resume(&state, approved(&state), RunOptions::default()));
    refused(first.resume(&state, approved(&state), with(&store, Some("c2"))));
    assert!(store.calls().is_empty());

    let (plain, _) = chat(approval(), vec![tool("publish", true)], 4);
    let plain_paused = result(&plain, "Publish.", RunOptions::default());
    let plain_state = plain_paused.state.expect("an interrupted run carries its state");
    let resumed = block_on(
        plain
            .resume(&plain_state, approved(&plain_state), with(&store, None))
            .expect("the run resumes")
            .result(),
    );
    assert_eq!(resumed.stop_reason, Some(StopReason::End));
    assert_eq!(resumed.output, Some(json!("Done.")));
    assert!(store.calls().is_empty());
}

/// FR-CV4: given a store holding 25 exchanges for c1, runs with last: 3 and without last, a store
/// whose load rejects and one whose append rejects, when runs with id c1 start, then load receives
/// last 3 then 10, the first request holds exactly the returned exchanges as alternating user and
/// assistant messages after the system message, and a rejection ends the run with run.error
/// conversation_failed, with no model call after a failed load and no run.finished after a failed
/// append
#[test]
fn loaded_history_and_store_failures() {
    let held: Vec<ConversationExchange> = (0..25)
        .map(|at| exchange(&format!("r{at}"), &format!("Q{at}"), json!(format!("O{at}"))))
        .collect();
    let history = |from: usize| -> Vec<Value> {
        held[from..]
            .iter()
            .flat_map(|exchange| {
                let output = exchange.output.as_str().expect("text");
                [
                    json!({ "role": "user", "content": exchange.input.parts() }),
                    said("assistant", output),
                ]
            })
            .collect()
    };
    let mut queries = Vec::new();
    for (last, from) in [(Some(3), 22), (None, 15)] {
        let store = Arc::new(conversation_store());
        store.exchanges.lock().expect("unpoisoned").insert("c1".to_owned(), held.clone());
        let (agent, model) = chat(vec![text(&["New."])], vec![], 4);
        let mut options = with(&store, Some("c1"));
        if let (Some(last), Some(conversation)) = (last, options.conversation.as_mut()) {
            conversation.last = last;
        }
        result(&agent, "Next?", options);
        let mut expected = vec![json!({ "role": "system", "content": "Be brief." })];
        expected.extend(history(from));
        expected.push(said("user", "Next?"));
        assert_eq!(json!(model.sent()[0].messages), json!(expected));
        queries.extend(store.calls().into_iter().filter_map(|call| match call {
            StoreCall::Load { last, .. } => Some(last),
            StoreCall::Append { .. } => None,
        }));
    }
    assert_eq!(queries, [3, 10]);

    let conversation_failed = |events: &[AgentEvent]| match events.last() {
        Some(AgentEvent::RunError { error }) => {
            assert_eq!(error.code.as_deref(), Some("conversation_failed"));
        }
        other => panic!("not a run.error: {other:?}"),
    };
    let (failed_load, model) = chat(vec![text(&["Never."])], vec![], 4);
    let failing = Arc::new(StoreDouble { fail: Some(Fail::Load), ..StoreDouble::default() });
    conversation_failed(&collect(&failed_load, "Q", with(&failing, Some("c1"))));
    assert!(model.sent().is_empty());

    let (failed_append, _) = chat(vec![text(&["Lost."])], vec![], 4);
    let failing = Arc::new(StoreDouble { fail: Some(Fail::Append), ..StoreDouble::default() });
    let events = collect(&failed_append, "Q", with(&failing, Some("c1")));
    conversation_failed(&events);
    assert!(!events.iter().any(|event| matches!(event, AgentEvent::RunFinished { .. })));
}
