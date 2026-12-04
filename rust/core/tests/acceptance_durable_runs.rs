// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/durable-runs.test.ts
//!
//! Durable runs, the core half (ADR 0008, sections 2 to 4): save points, idempotency keys and the
//! run's answers to a save port that loses its lease or fails. A Rust save port cannot throw: a
//! port that rejects and one that throws are both an `Err`.

mod support;

use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AbortSignal, Agent, AgentEvent, ApprovalAnswer, Approvals, Budget, Decision,
    Effect, ErrorCode, Middleware, ModelPort, ModelRequest, ModelStreamPart, RunEnd, RunHandle,
    RunOptions, RunResult, Save, SerializedRunState, StopReason, StreamText, ToolOutput,
    define_agent,
};
use lugos_core::{Conversation, FinishReason, UnifiedFinishReason};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::conversation_store::StoreDouble;
use support::save_port::{SaveAnswer, SavePortDouble, point, save_port};
use support::{ScriptedModel, TestTool, settings, text, tool, tool_turn};

type Log = Arc<Mutex<Vec<String>>>;
type Turns = Vec<Vec<ModelStreamPart>>;

fn push(log: &Log, entry: &str) {
    log.lock().expect("unpoisoned").push(entry.to_owned());
}

fn logged(log: &Log) -> Vec<String> {
    log.lock().expect("unpoisoned").clone()
}

/// A scripted model that appends `model` to the log at each model call.
struct LoggedModel {
    inner: ScriptedModel,
    log: Log,
}

impl LoggedModel {
    fn calls(&self) -> usize {
        self.inner.sent().len()
    }
}

impl ModelPort for LoggedModel {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        push(&self.log, "model");
        self.inner.stream(request)
    }
}

/// A `read` tool that appends `tool:lookup` to the log; `needs_approval` makes it interrupt.
fn lookup(log: &Log, needs_approval: bool) -> TestTool {
    let log = Arc::clone(log);
    let mut lookup = tool("lookup", move |_, _| {
        push(&log, "tool:lookup");
        futures::future::ready(Ok(ToolOutput::Value(json!("found")))).boxed()
    });
    lookup.spec.description = "Looks a title up.".to_owned();
    lookup.needs_approval = needs_approval;
    lookup
}

fn calling() -> Vec<ModelStreamPart> {
    tool_turn(&[("c1", "lookup", "{}")])
}

#[derive(Default)]
struct Options {
    turns: Option<Turns>,
    needs_approval: bool,
    answer: Option<support::save_port::Answer>,
    budget: Option<Budget>,
    middleware: Vec<Middleware>,
}

/// A held-text agent over `lookup`, a conversation store and the model, with a logging port.
struct Scenario {
    log: Log,
    model: Arc<LoggedModel>,
    store: Arc<StoreDouble>,
    port: Arc<SavePortDouble>,
    agent: Agent,
}

impl Scenario {
    fn new(options: Options) -> Self {
        let log: Log = Arc::default();
        let turns = options.turns.unwrap_or_else(|| vec![calling(), text(&["Found it."])]);
        let model = Arc::new(LoggedModel { inner: ScriptedModel::new(turns), log: log.clone() });
        let store = Arc::new(StoreDouble { log: Some(log.clone()), ..StoreDouble::default() });
        let mut port = save_port().logging(log.clone());
        if let Some(answer) = options.answer {
            port = port.answering(answer);
        }
        let mut agent_options = settings::<()>("librarian");
        agent_options.tools = vec![lookup(&log, options.needs_approval).arc()];
        agent_options.stream_text = Some(StreamText::Held);
        agent_options.middleware = options.middleware;
        let budget = options.budget.unwrap_or_else(|| Budget::new(4));
        let agent = define_agent(model.clone(), budget, agent_options).expect("a valid agent");
        Self { log, model, store, port: Arc::new(port), agent }
    }

    fn run(&self, durable: bool, signal: Option<AbortSignal>) -> RunHandle {
        let mut options = RunOptions::default();
        options.conversation =
            Some(Conversation::new(self.store.clone(), Some("thread-1".to_owned())));
        if durable {
            options.durable = Some(self.port.clone());
        }
        options.signal = signal;
        self.agent.run("Find the title.", options).expect("the run starts")
    }

    fn collect(&self, run: RunHandle) -> Vec<AgentEvent> {
        block_on(self.port.collect(run))
    }

    fn saves(&self) -> Vec<(Save, usize)> {
        self.port.saves.lock().expect("unpoisoned").clone()
    }
}

fn index_of(events: &[AgentEvent], kind: &str) -> Option<usize> {
    events.iter().position(|event| json!(event)["type"] == kind)
}

fn points(saves: &[(Save, usize)]) -> Vec<String> {
    saves.iter().map(|(save, _)| point(save)).collect()
}

fn state_of(save: &Save) -> Option<&SerializedRunState> {
    match save {
        Save::Checkpoint { state, .. } | Save::Interrupt { state } | Save::End { state, .. } => {
            Some(state)
        }
        _ => None,
    }
}

fn saved_point(save: &Save) -> Value {
    json!(state_of(save).and_then(|state| state.saved.as_ref()))
}

fn collect(run: RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

/// FR-RS3: given an agent with a conversation store double, streamText: 'held', a lookup (read)
/// tool, a script whose step 1 calls it and whose step 2 ends with text, and durable set to the
/// save port double; the same run without durable; a variant whose tool needs approval, when they
/// run, then with the port the saves are, in order: created (the run's first state) before
/// run.started is yielded; model before each model call; reply before the reply's held text.delta
/// and before any tool runs; the conversation append; end with { stopReason: 'end', output },
/// output equal to the stored exchange's, before run.finished is yielded; no save carries a
/// journal entry for lookup; without durable, the events are identical (ids normalised) and
/// nothing is saved; the approval variant saves interrupt with the interrupt state before its
/// interrupt event
#[test]
fn save_points_of_a_durable_run() {
    let durable = Scenario::new(Options::default());
    let events = durable.collect(durable.run(true, None));
    let saves = durable.saves();

    assert_eq!(
        logged(&durable.log),
        [
            "save:created",
            "load",
            "save:model",
            "model",
            "save:reply",
            "tool:lookup",
            "save:model",
            "model",
            "save:reply",
            "append",
            "save:end",
        ]
    );
    let [created, model1, _, model2, reply2, ended] = &saves[..] else {
        panic!("six saves, not {}", saves.len())
    };
    assert_eq!(created.1, 0);
    let first = state_of(&created.0).expect("a state");
    assert_eq!((first.version, first.run_id.as_str()), (1, "id-1"));
    assert_eq!((first.agent.as_str(), first.step), ("librarian", 0));
    assert_eq!(saved_point(&created.0), json!({ "point": "created" }));
    assert_eq!(
        json!(first.messages),
        json!([{ "role": "user", "content": [{ "type": "text", "text": "Find the title." }] }])
    );
    for model in [model1, model2] {
        assert_eq!(saved_point(&model.0), json!({ "point": "model" }));
    }
    let delta = index_of(&events, "text.delta").expect("a text.delta");
    assert!(reply2.1 <= delta);
    assert_eq!(saved_point(&reply2.0), json!({ "point": "reply" }));
    let stored: Vec<Value> =
        durable.store.held("thread-1").into_iter().map(|exchange| exchange.output).collect();
    assert_eq!(stored, [json!("Found it.")]);
    let Save::End { end, .. } = &ended.0 else { panic!("an end save") };
    assert_eq!(json!(end), json!({ "stopReason": "end", "output": "Found it." }));
    assert!(ended.1 <= index_of(&events, "run.finished").expect("run.finished"));
    assert!(
        saves.iter().all(|(save, _)| !matches!(save, Save::Begin { .. } | Save::Settle { .. }))
    );

    let plain = Scenario::new(Options::default());
    assert_eq!(collect(plain.run(false, None)), events);
    assert!(plain.saves().is_empty());

    let asking = Scenario::new(Options { needs_approval: true, ..Options::default() });
    let interrupted = asking.collect(asking.run(true, None));
    assert_eq!(points(&asking.saves()), ["created", "model", "reply", "interrupt"]);
    let asked = interrupted.iter().find_map(|event| match event {
        AgentEvent::Interrupt { state, .. } => Some(state.as_ref().clone()),
        _ => None,
    });
    let saves = asking.saves();
    let saved = saves.last().expect("a save");
    assert_eq!(state_of(&saved.0).cloned(), asked);
    assert!(saved.1 <= index_of(&interrupted, "interrupt").expect("an interrupt"));
}

/// FR-RS4: given a resume of a checkpoint without durable; a durable run whose signal aborted
/// before it starts, when run is called, then the resume throws LugosConfigError, with no save and
/// no model call; the aborted run ends aborted with no save
#[test]
fn a_checkpoint_needs_durable_and_an_early_abort_saves_nothing() {
    let source = Scenario::new(Options::default());
    source.collect(source.run(true, None));
    let saves = source.saves();
    let checkpoint = saves
        .iter()
        .find(|(save, _)| point(save) == "reply")
        .and_then(|(save, _)| state_of(save))
        .expect("a reply checkpoint");

    let resumed = Scenario::new(Options::default());
    let mut options = RunOptions::default();
    options.conversation = Some(Conversation::new(resumed.store.clone(), None));
    let refused = resumed.agent.resume(checkpoint, Approvals::new(), options);
    assert_eq!(refused.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));
    assert_eq!(resumed.model.calls(), 0);
    assert!(resumed.saves().is_empty());

    let aborted = Scenario::new(Options::default());
    let controller = AbortController::new();
    controller.abort();
    let events = aborted.collect(aborted.run(true, Some(controller.signal())));
    assert_eq!(
        events.iter().map(|event| json!(event)).collect::<Vec<_>>(),
        [
            json!({ "type": "run.started", "runId": "id-1", "agent": "librarian", "model": "test:scripted" }),
            json!({ "type": "run.finished", "stopReason": "aborted" }),
        ]
    );
    assert!(aborted.saves().is_empty());
    assert_eq!(aborted.model.calls(), 0);
}

/// A model that fires the abort at its model call, then never answers.
struct AbortingModel(AbortController);

impl ModelPort for AbortingModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let controller = self.0.clone();
        stream::once(async move {
            controller.abort();
            futures::future::pending::<ModelStreamPart>().await
        })
        .boxed()
    }
}

/// FR-RS5: given durable runs that end end, max_steps, budget, denied (a beforeModel deny),
/// aborted (an abort during a model call) and with run.error (model_incomplete); a run whose save
/// port rejects at the reply save; one whose port throws there, when they run, then each of the
/// first six saves end once, with its stop reason (and output for end) or its error, before its
/// terminal event; the last two end with run.error code run_store_failed, after run.started, with
/// no later save, no tool call, no model call and no conversation append
#[test]
fn every_end_is_saved_once_and_a_failing_store_fails_the_run() {
    let cut = vec![
        ModelStreamPart::TextDelta { delta: "Cut".to_owned() },
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::Length, raw: None },
            usage: None,
        },
    ];
    let mut tight = Budget::new(4);
    tight.max_input_tokens = Some(1);
    let mut deny = Middleware::default();
    deny.before_model = Some(Arc::new(|_| {
        futures::future::ready(Ok(Decision::Deny { reason: "quota".to_owned() })).boxed()
    }));
    let cases = vec![
        (Options::default(), json!({ "stopReason": "end", "output": "Found it." })),
        (
            Options { budget: Some(Budget::new(1)), ..Options::default() },
            json!({ "stopReason": "max_steps" }),
        ),
        (Options { budget: Some(tight), ..Options::default() }, json!({ "stopReason": "budget" })),
        (
            Options { middleware: vec![deny], ..Options::default() },
            json!({ "stopReason": "denied" }),
        ),
        (Options { turns: Some(vec![cut]), ..Options::default() }, json!("model_incomplete")),
    ];
    for (options, end) in cases {
        let setup = Scenario::new(options);
        let events = setup.collect(setup.run(true, None));
        let saves = setup.saves();
        let ends: Vec<&(Save, usize)> =
            saves.iter().filter(|(save, _)| point(save) == "end").collect();
        assert_eq!(ends.len(), 1, "{end}");
        let Some((Save::End { end: saved, .. }, _)) = saves.last() else {
            panic!("the last save is the end")
        };
        match saved {
            RunEnd::Failed { error } => {
                assert_eq!(error.code.as_deref(), end.as_str());
            }
            stopped => assert_eq!(json!(stopped), end),
        }
        assert_eq!(ends[0].1, events.len() - 1, "{end}");
    }

    let stuck = Scenario::new(Options::default());
    let controller = AbortController::new();
    let aborting = Arc::new(AbortingModel(controller.clone()));
    let mut options = settings::<()>("librarian");
    options.tools = Vec::new();
    let agent = define_agent(aborting.clone(), Budget::new(2), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.durable = Some(stuck.port.clone());
    run_options.signal = Some(controller.signal());
    run_options.model = Some(aborting);
    let aborted_events = stuck.collect(agent.run("Go.", run_options).expect("the run starts"));
    assert_eq!(
        aborted_events.last().map(|event| json!(event)),
        Some(json!({ "type": "run.finished", "stopReason": "aborted" }))
    );
    let saves = stuck.saves();
    assert_eq!(points(&saves), ["created", "model", "end"]);
    let Some((Save::End { end, .. }, yielded)) = saves.last() else { panic!("an end save") };
    assert_eq!(json!(end)["stopReason"], "aborted");
    assert_eq!(*yielded, aborted_events.len() - 1);

    for answer in [SaveAnswer::Reject, SaveAnswer::Throw] {
        let failing =
            Scenario::new(Options {
                answer: Some(Box::new(move |save, _| {
                    if point(save) == "reply" { answer } else { SaveAnswer::Ok }
                })),
                ..Options::default()
            });
        let events = failing.collect(failing.run(true, None));
        assert_eq!(json!(events[0])["type"], "run.started");
        let last = json!(events.last().expect("an event"));
        assert_eq!(
            (&last["type"], &last["error"]["code"]),
            (&json!("run.error"), &json!("run_store_failed"))
        );
        let log = logged(&failing.log);
        assert_eq!(log.last().map(String::as_str), Some("save:reply"));
        assert_eq!(log.iter().filter(|entry| *entry == "model").count(), 1);
        let methods: Vec<&str> = failing
            .store
            .calls()
            .iter()
            .map(|call| match call {
                support::conversation_store::StoreCall::Load { .. } => "load",
                support::conversation_store::StoreCall::Append { .. } => "append",
            })
            .collect();
        assert_eq!(methods, ["load"]);
    }
}

/// Tools `a`, `b` and `c` that record their keys; `b` needs approval when `asking`.
fn keyed(turns: Turns, asking: bool) -> (Log, Agent) {
    let keys: Log = Arc::default();
    let make = |name: &str, needs_approval: bool| {
        let (keys, label) = (Arc::clone(&keys), name.to_owned());
        let mut made = tool(name, move |_, ctx: lugos_core::ToolContext| {
            push(&keys, &format!("{label}={}", ctx.idempotency_key));
            futures::future::ready(Ok(ToolOutput::Value(json!("done")))).boxed()
        });
        made.effect = Effect::Write;
        made.needs_approval = needs_approval;
        made.arc()
    };
    let mut options = settings::<()>("keeper");
    options.tools = vec![make("a", false), make("b", asking), make("c", false)];
    let model = Arc::new(ScriptedModel::new(turns));
    (keys, define_agent(model, Budget::new(4), options).expect("a valid agent"))
}

fn two_then_one() -> Turns {
    vec![
        tool_turn(&[("c1", "a", "{}"), ("c2", "b", "{}")]),
        tool_turn(&[("c1", "c", "{}")]),
        text(&["Done."]),
    ]
}

/// FR-IK1: given tools that record ctx.idempotencyKey; a run whose step 1 calls two tools and step
/// 2 one tool, through a provider double that repeats the callId c1 in both steps; a second run of
/// the same script; a run interrupted for approval of its second call, whose state goes through a
/// JSON round trip and resumes approved; each without durable, when they run, then the keys are
/// <runId>:1:0, <runId>:1:1 and <runId>:2:0; the second run's keys share none with the first's;
/// the resumed call executes with the key of its original step and index
#[test]
fn idempotency_keys_follow_the_run_step_and_index() {
    let (keys, agent) = keyed([two_then_one(), two_then_one()].concat(), false);
    let first = block_on(agent.run("Go.", RunOptions::default()).expect("starts").result());
    assert_eq!(first.stop_reason, Some(StopReason::End));
    let first_keys = logged(&keys);
    // The run's id is the first id; each model call takes one more for its message id.
    assert_eq!(first_keys, ["a=id-1:1:0", "b=id-1:1:1", "c=id-1:2:0"]);
    keys.lock().expect("unpoisoned").clear();
    block_on(agent.run("Again.", RunOptions::default()).expect("starts").result());
    let second = logged(&keys);
    assert_eq!(second.len(), 3);
    let key_of = |entry: &String| entry[entry.find('=').expect("a key") + 1..].to_owned();
    let earlier: Vec<String> = first_keys.iter().map(key_of).collect();
    assert!(second.iter().map(key_of).all(|key| !earlier.contains(&key)));
    let run = key_of(&second[0]).split(':').next().expect("a run id").to_owned();
    assert_eq!(
        second.iter().map(key_of).collect::<Vec<_>>(),
        [format!("{run}:1:0"), format!("{run}:1:1"), format!("{run}:2:0")]
    );

    let (asked_keys, asking) = keyed(two_then_one(), true);
    let interrupted = block_on(asking.run("Go.", RunOptions::default()).expect("starts").result());
    assert_eq!(interrupted.stop_reason, Some(StopReason::Interrupted));
    assert_eq!(logged(&asked_keys), ["a=id-1:1:0"]);
    let text = serde_json::to_string(&interrupted.state).expect("JSON");
    let state: SerializedRunState = serde_json::from_str(&text).expect("a state");
    let mut approvals = Approvals::new();
    approvals.insert(
        state.approvals[0].request_id.clone(),
        ApprovalAnswer::Approved { input: None, content: None },
    );
    let resumed = block_on(
        asking.resume(&state, approvals, RunOptions::default()).expect("resumes").result(),
    );
    assert_eq!(resumed.stop_reason, Some(StopReason::End));
    assert_eq!(logged(&asked_keys), ["a=id-1:1:0", "b=id-1:1:1", "c=id-1:2:0"]);

    // The code fixture's scenario (FR-LANG21): each tool returns its key.
    let returning = |name: &str| {
        let label = name.to_owned();
        let mut made = tool(name, move |_, ctx: lugos_core::ToolContext| {
            let key = format!("{label}={}", ctx.idempotency_key);
            futures::future::ready(Ok(ToolOutput::Value(json!(key)))).boxed()
        });
        made.effect = Effect::Write;
        made.arc()
    };
    let mut options = settings::<()>("keeper");
    options.tools = vec![returning("a"), returning("b"), returning("c")];
    let model = Arc::new(ScriptedModel::new(two_then_one()));
    let agent = define_agent(model, Budget::new(4), options).expect("a valid agent");
    let events = collect(agent.run("Go.", RunOptions::default()).expect("starts"));
    assert_eq!(lines(&events), fixture("durable-runs/idempotency-keys"));
}

fn lines(events: &[AgentEvent]) -> Vec<Value> {
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": RunResult::from_events(events) }));
    lines
}

fn fixture(name: &str) -> Vec<Value> {
    let path =
        format!("{}/../../conformance/fixtures/events/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-LS2: given a durable run whose save port answers lost to, in turn, the created, model,
/// reply, interrupt and end saves, when they run, then each ends with run.error code lease_lost,
/// a value, emitted after run.started (also for the created save); after the lost save there is
/// no other save, no model call, no tool call, no conversation append and no run.finished
#[test]
fn a_lost_lease_ends_the_run() {
    for lost_at in ["created", "model", "reply", "interrupt", "end"] {
        let lost = Scenario::new(Options {
            needs_approval: lost_at == "interrupt",
            answer: Some(Box::new(move |save, _| {
                if point(save) == lost_at { SaveAnswer::Lost } else { SaveAnswer::Ok }
            })),
            ..Options::default()
        });
        let events = lost.collect(lost.run(true, None));
        assert_eq!(json!(events[0])["type"], "run.started", "{lost_at}");
        let last = json!(events.last().expect("an event"));
        assert_eq!(
            (&last["type"], &last["error"]["code"]),
            (&json!("run.error"), &json!("lease_lost"))
        );
        assert!(index_of(&events, "run.finished").is_none());
        assert!(index_of(&events, "interrupt").is_none());
        let log = logged(&lost.log);
        let saved = format!("save:{lost_at}");
        assert_eq!(log.last(), Some(&saved));
        assert_eq!(log.iter().filter(|entry| **entry == saved).count(), 1);
    }
}
