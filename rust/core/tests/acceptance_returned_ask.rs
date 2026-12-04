// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/returned-ask.test.ts
//!
//! A returned ask (ADR 0010, section 4): a tool asks the user by returning a `ToolElicitation`;
//! the resume calls it again with the answer and its carry, and the attempt rule covers each
//! round. A carry or form JSON cannot hold is not expressible in Rust, whose values are JSON.

mod support;

use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, Either};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, Budget, Decision, DenialAction, Effect, Elicitation,
    JournalEntry, Middleware, ModelRequest, ModelStreamPart, OutcomeUnknown, RunHandle, RunOptions,
    RunResult, Save, SavePort, SerializedRunState, SettledOutcome, StopReason, ToolContext,
    ToolElicitation, ToolOutput, ToolResult, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::save_port::{SaveAnswer, SavePortDouble, point, save_port};
use support::{ScriptedModel, object, settings, text, tool, tool_turn};

type Turns = Vec<Vec<ModelStreamPart>>;

/// One execution of a tool, as the tool saw it.
#[derive(Debug, Clone, PartialEq)]
struct Execution {
    name: String,
    call_id: String,
    idempotency_key: String,
    answer: Option<Value>,
    carry: Option<Value>,
}

type Executions = Arc<Mutex<Vec<Execution>>>;
/// Fires a oneshot once.
type Fire = Arc<Mutex<Option<oneshot::Sender<()>>>>;

fn record(executions: &Executions, name: &str, ctx: &ToolContext) {
    executions.lock().expect("unpoisoned").push(Execution {
        name: name.to_owned(),
        call_id: ctx.call_id.clone(),
        idempotency_key: ctx.idempotency_key.clone(),
        answer: ctx.answer.clone(),
        carry: ctx.carry.clone(),
    });
}

fn date_form() -> Elicitation {
    Elicitation {
        message: "Which date?".to_owned(),
        requested_schema: object(
            json!({ "type": "object", "properties": { "date": { "type": "string" } } }),
        ),
    }
}

fn ok_form() -> Elicitation {
    Elicitation {
        message: "Confirm?".to_owned(),
        requested_schema: object(
            json!({ "type": "object", "properties": { "ok": { "type": "boolean" } } }),
        ),
    }
}

fn carry() -> Value {
    json!({ "requestState": "opaque-1", "round": 1 })
}

/// The plain object `echo` returns: a value result, not an ask.
fn echoed() -> Value {
    json!({ "callId": "c3", "name": "echo", "kind": "value", "output": { "elicitation": date_form(), "carry": carry() } })
}

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on((&mut run).collect::<Vec<_>>());
    (events, block_on(run.result()))
}

fn interrupts_of(events: &[AgentEvent]) -> Vec<(lugos_core::ApprovalRequest, SerializedRunState)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((
                request.clone(),
                serde_json::from_value(json!(state)).expect("a state round-trips"),
            )),
            _ => None,
        })
        .collect()
}

fn results_of(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

fn tool_message_of(request: Option<&ModelRequest>) -> String {
    let messages = request.map(|request| request.messages.clone()).unwrap_or_default();
    let tools: Vec<_> =
        messages.iter().filter(|message| json!(message)["role"] == "tool").collect();
    json!(tools).to_string()
}

struct Asker {
    agent: lugos_core::Agent,
    model: Arc<ScriptedModel>,
    consulted: Arc<Mutex<Vec<String>>>,
}

/// `book` asks with a carry, then returns V; `confirm` asks without one; `echo` returns a plain
/// object with an ask's keys. `after_tool` logs the tool calls it is consulted for.
fn asker(turns: Turns, executions: &Executions) -> Asker {
    let consulted = Arc::new(Mutex::new(Vec::new()));
    let book = {
        let executions = Arc::clone(executions);
        let mut each = tool::<(), _>("book", move |_, ctx| {
            record(&executions, "book", &ctx);
            let output = match &ctx.answer {
                None => {
                    ToolOutput::Elicitation(ToolElicitation::new(date_form()).with_carry(carry()))
                }
                Some(answer) => ToolOutput::Value(
                    json!({ "booked": answer, "carry": ctx.carry.clone().unwrap_or(Value::Null) }),
                ),
            };
            future::ready(Ok(output)).boxed()
        });
        each.effect = Effect::External;
        each.arc()
    };
    let confirm = {
        let executions = Arc::clone(executions);
        tool::<(), _>("confirm", move |_, ctx| {
            record(&executions, "confirm", &ctx);
            let output = match &ctx.answer {
                None => ToolOutput::Elicitation(ToolElicitation::new(ok_form())),
                Some(answer) => ToolOutput::Value(json!({ "confirmed": answer })),
            };
            future::ready(Ok(output)).boxed()
        })
        .arc()
    };
    let echo = {
        let executions = Arc::clone(executions);
        tool::<(), _>("echo", move |_, ctx| {
            record(&executions, "echo", &ctx);
            let output = json!({ "elicitation": date_form(), "carry": carry() });
            future::ready(Ok(ToolOutput::Value(output))).boxed()
        })
        .arc()
    };
    let mut middleware = Middleware::default();
    let log = Arc::clone(&consulted);
    middleware.after_tool = Some(Arc::new(move |_, call, _| {
        log.lock().expect("unpoisoned").push(call.name);
        future::ready(Ok(Decision::Proceed)).boxed()
    }));
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings("asker");
    options.tools = vec![book, confirm, echo];
    options.middleware = vec![middleware];
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("a valid agent");
    Asker { agent, model, consulted }
}

fn ask_turn() -> Vec<ModelStreamPart> {
    tool_turn(&[("c1", "book", "{}"), ("c2", "confirm", "{}"), ("c3", "echo", "{}")])
}

struct Asked {
    first: Asker,
    events: Vec<AgentEvent>,
    state: SerializedRunState,
    executions: Executions,
    book: String,
    confirm: String,
}

/// The run of FR-MI1, interrupted by the two asks; its state after a JSON round trip.
fn asked() -> Asked {
    let executions: Executions = Arc::default();
    let first = asker(vec![ask_turn()], &executions);
    let (events, _) =
        drive(first.agent.run("Book it.", RunOptions::default()).expect("the run starts"));
    let (_, state) = interrupts_of(&events).into_iter().next().expect("the asks interrupted");
    let id = |name: &str| {
        state
            .approvals
            .iter()
            .find(|request| request.call.as_ref().is_some_and(|call| call.name == name))
            .map(|request| request.request_id.clone())
            .unwrap_or_default()
    };
    let (book, confirm) = (id("book"), id("confirm"));
    Asked { first, events, state, executions, book, confirm }
}

/// A durable `publish` (write) tool that asks twice, keeping the first answer in its carry.
fn publisher(
    turns: Turns,
    executions: &Executions,
    log: &Arc<Mutex<Vec<String>>>,
) -> lugos_core::Agent {
    let (executions, log) = (Arc::clone(executions), Arc::clone(log));
    let mut publish = tool::<(), _>("publish", move |_, ctx| {
        record(&executions, "publish", &ctx);
        log.lock().expect("unpoisoned").push("execute".to_owned());
        let round = ctx.carry.as_ref().and_then(|carry| carry.get("round")).cloned();
        let answer = ctx.answer.clone().unwrap_or(Value::Null);
        let output = match round {
            None => ToolOutput::Elicitation(
                ToolElicitation::new(date_form()).with_carry(json!({ "round": 1 })),
            ),
            Some(round) if round == json!(1) => ToolOutput::Elicitation(
                ToolElicitation::new(ok_form()).with_carry(json!({ "round": 2, "first": answer })),
            ),
            Some(_) => {
                let first = ctx.carry.as_ref().and_then(|carry| carry.get("first")).cloned();
                ToolOutput::Value(json!({ "date": first.unwrap_or(Value::Null), "ok": answer }))
            }
        };
        future::ready(Ok(output)).boxed()
    });
    publish.spec.description = "Publishes.".to_owned();
    publish.effect = Effect::Write;
    let mut options = settings("publisher");
    options.tools = vec![publish.arc()];
    define_agent(Arc::new(ScriptedModel::new(turns)), Budget::new(3), options)
        .expect("a valid agent")
}

fn publish_turn() -> Vec<ModelStreamPart> {
    tool_turn(&[("c1", "publish", "{}")])
}

fn date() -> Value {
    json!({ "date": "2026-12-24" })
}

fn ok() -> Value {
    json!({ "ok": true })
}

fn approved(content: Value) -> ApprovalAnswer {
    ApprovalAnswer::Approved { input: None, content: Some(content) }
}

fn durable(port: &Arc<SavePortDouble>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(Arc::clone(port) as Arc<dyn SavePort>);
    options
}

fn collect(port: &SavePortDouble, mut run: RunHandle) -> Vec<AgentEvent> {
    block_on(port.collect(&mut run))
}

struct RoundOne {
    port: Arc<SavePortDouble>,
    events: Vec<AgentEvent>,
    state: SerializedRunState,
    request_id: String,
    key: String,
}

/// A durable run of `publisher` that asks round 1: its interrupt state and request id.
fn round_one(executions: &Executions, log: &Arc<Mutex<Vec<String>>>) -> RoundOne {
    let port = Arc::new(save_port().logging(Arc::clone(log)));
    let agent = publisher(vec![publish_turn()], executions, log);
    let events = collect(&port, agent.run("Publish.", durable(&port)).expect("the run starts"));
    let (request, state) = interrupts_of(&events).into_iter().next().expect("round 1 asked");
    let key = format!("{}:1:0", state.run_id);
    RoundOne { port, events, state, request_id: request.request_id, key }
}

fn entry(key: &str, attempt: Option<&str>) -> JournalEntry {
    JournalEntry { key: key.to_owned(), attempt: attempt.map(str::to_owned), outcome: None }
}

/// FR-MI1: given a tool whose execute returns toolElicitation(e, carry) the first time and a value
/// V built from ctx.answer and ctx.carry the second, a tool that asks with toolElicitation(e) and
/// no carry, and a plain object with the same keys returned by another tool, when the run calls
/// each, then is resumed approved with content after a JSON round trip of the interrupt state, then
/// the first run ends interrupted with one request holding elicitation e, carry, the call and the
/// effect, afterTool not consulted for the ask; the resume runs execute once more with the same
/// callId and idempotencyKey, ctx.answer equal to content and ctx.carry equal to carry, and the
/// model next request holds V; the carry-less ask is re-run the same way with ctx.carry undefined;
/// the plain object is a value result, not an ask
#[test]
fn a_returned_ask() {
    let Asked { first, events, state, executions, book, confirm } = asked();
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None })
    );
    let mut approvals = json!(state.approvals);
    for request in approvals.as_array_mut().expect("an array") {
        assert!(request["reason"].is_string());
        request.as_object_mut().expect("an object").remove("reason");
    }
    assert_eq!(
        approvals,
        json!([
            {
                "requestId": book,
                "call": { "callId": "c1", "name": "book", "input": "{}" },
                "effect": "external",
                "elicitation": date_form(),
                "carry": carry(),
            },
            {
                "requestId": confirm,
                "call": { "callId": "c2", "name": "confirm", "input": "{}" },
                "effect": "read",
                "elicitation": ok_form(),
            },
        ])
    );
    assert_eq!(*first.consulted.lock().expect("unpoisoned"), ["echo"]);
    let executed = executions.lock().expect("unpoisoned").clone();
    let names: Vec<&str> = executed.iter().map(|each| each.name.as_str()).collect();
    assert_eq!(names, ["book", "confirm", "echo"]);
    let (booked, confirmed) = (executed[0].clone(), executed[1].clone());

    let content = date();
    let approvals: Approvals =
        [(book.clone(), approved(content.clone())), (confirm.clone(), approved(ok()))].into();
    let again: Executions = Arc::default();
    let resumed = asker(vec![text(&["Booked."])], &again);
    let (done, _) =
        drive(resumed.agent.resume(&state, approvals, RunOptions::default()).expect("resumes"));
    assert!(matches!(
        done.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));
    let again = again.lock().expect("unpoisoned").clone();
    assert_eq!(
        again,
        [
            Execution { answer: Some(content.clone()), carry: Some(carry()), ..booked.clone() },
            Execution { answer: Some(ok()), carry: None, ..confirmed },
        ]
    );
    assert_eq!(again[0].idempotency_key, booked.idempotency_key);
    let sent = tool_message_of(resumed.model.sent().first());
    assert!(sent.contains(&json!({ "booked": content, "carry": carry() }).to_string()));
    assert!(sent.contains(&json!({ "confirmed": ok() }).to_string()));
    assert_eq!(json!(results_of(&done)[2]), echoed());

    // The fixture's scenario keeps one ask and the plain object (FR-LANG21).
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/returned-ask/ask-and-a-value.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    assert_eq!(scenario_lines(), expected);
}

/// The fixture's scenario: `book` and `echo`, an `after_tool` that proceeds, then a resume.
fn scenario_lines() -> Vec<Value> {
    let executions: Executions = Arc::default();
    let book = {
        let executions = Arc::clone(&executions);
        let mut each = tool::<(), _>("book", move |_, ctx| {
            record(&executions, "book", &ctx);
            let output = match &ctx.answer {
                None => {
                    ToolOutput::Elicitation(ToolElicitation::new(date_form()).with_carry(carry()))
                }
                Some(answer) => ToolOutput::Value(
                    json!({ "booked": answer, "carry": ctx.carry.clone().unwrap_or(Value::Null) }),
                ),
            };
            future::ready(Ok(output)).boxed()
        });
        each.effect = Effect::External;
        each.arc()
    };
    let echo = tool::<(), _>("echo", |_, _| {
        let output = json!({ "elicitation": date_form(), "carry": carry() });
        future::ready(Ok(ToolOutput::Value(output))).boxed()
    })
    .arc();
    let mut middleware = Middleware::default();
    middleware.after_tool = Some(Arc::new(|_, _, _| future::ready(Ok(Decision::Proceed)).boxed()));
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "book", "{}"), ("c3", "echo", "{}")]),
        text(&["Booked."]),
    ]));
    let mut options = settings("asker");
    options.tools = vec![book, echo];
    options.middleware = vec![middleware];
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let (mut events, paused) =
        drive(agent.run("Book it.", RunOptions::default()).expect("the run starts"));
    let state = paused.state.expect("the asks interrupted the run");
    let approvals: Approvals = state
        .approvals
        .iter()
        .map(|request| (request.request_id.clone(), approved(date())))
        .collect();
    let (more, result) =
        drive(agent.resume(&state, approvals, RunOptions::default()).expect("resumes"));
    events.extend(more);
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    lines
}

/// FR-MI2: given the interrupt of FR-MI1, when it is resumed denied with a reason and action
/// decline, then execute is not called again, the model receives a denied result with the reason
/// and the run continues
#[test]
fn a_returned_ask_declined() {
    let Asked { state, book, confirm, .. } = asked();
    let reason = "Not this week.";
    let denied = || ApprovalAnswer::Denied {
        reason: Some(reason.to_owned()),
        action: Some(DenialAction::Decline),
    };
    let approvals: Approvals = [(book, denied()), (confirm, denied())].into();
    let again: Executions = Arc::default();
    let resumed = asker(vec![text(&["Not booked."])], &again);
    let (done, _) =
        drive(resumed.agent.resume(&state, approvals, RunOptions::default()).expect("resumes"));
    assert!(again.lock().expect("unpoisoned").is_empty());
    let sent = tool_message_of(resumed.model.sent().first());
    assert!(sent.contains(&json!({ "code": "denied", "message": reason }).to_string()));
    assert_eq!(
        json!(results_of(&done)),
        json!([
            { "callId": "c1", "name": "book", "kind": "denied", "output": { "code": "denied", "message": reason } },
            { "callId": "c2", "name": "confirm", "kind": "denied", "output": { "code": "denied", "message": reason } },
            echoed(),
        ])
    );
    assert_eq!(
        json!(done.last()),
        json!({ "type": "run.finished", "stopReason": "end", "output": "Not booked." })
    );
}

fn begin_of(port: &SavePortDouble) -> Option<JournalEntry> {
    port.saved().into_iter().find_map(|save| match save {
        Save::Begin { entry } => Some(entry),
        _ => None,
    })
}

/// FR-MI3: given a durable run whose write tool asks through toolElicitation (round 1), then again
/// (round 2), then returns V, when it runs, is resumed approved, then resumed approved again, then
/// each execution is preceded by a begin save for the same key; the first carries no attempt, the
/// second the round-1 requestId, the third the round-2 requestId; no ask produces a settle save; no
/// unknown-outcome request is raised; the last execution's settle holds V
#[test]
fn a_durable_returned_ask() {
    let executions: Executions = Arc::default();
    let (log_one, log_two, log_three): (Arc<Mutex<Vec<String>>>, _, _) =
        (Arc::default(), Arc::default(), Arc::default());
    let one = round_one(&executions, &log_one);

    let two_port = Arc::new(
        save_port().logging(Arc::clone(&log_two)).with_journal(vec![entry(&one.key, None)]),
    );
    let approvals: Approvals = [(one.request_id.clone(), approved(date()))].into();
    let two_events = collect(
        &two_port,
        publisher(vec![], &executions, &log_two)
            .resume(&one.state, approvals, durable(&two_port))
            .expect("resumes"),
    );
    let (two_ask, two) = interrupts_of(&two_events).into_iter().next().expect("round 2 asked");
    let two_id = two_ask.request_id;

    let three_port = Arc::new(
        save_port()
            .logging(Arc::clone(&log_three))
            .with_journal(vec![entry(&one.key, Some(&one.request_id))]),
    );
    let approvals: Approvals = [(two_id.clone(), approved(ok()))].into();
    let three_events = collect(
        &three_port,
        publisher(vec![text(&["Published."])], &executions, &log_three)
            .resume(&two, approvals, durable(&three_port))
            .expect("resumes"),
    );
    assert!(matches!(
        three_events.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));

    assert_eq!(executions.lock().expect("unpoisoned").len(), 3);
    for log in [&log_one, &log_two, &log_three] {
        let log = log.lock().expect("unpoisoned").clone();
        assert_eq!(log.iter().filter(|entry| *entry == "execute").count(), 1);
        let at = log.iter().position(|entry| entry == "execute").expect("an execution");
        assert_eq!(log[at - 1], format!("save:begin:{}", one.key));
    }
    assert_eq!(
        [begin_of(&one.port), begin_of(&two_port), begin_of(&three_port)],
        [
            Some(entry(&one.key, None)),
            Some(entry(&one.key, Some(&one.request_id))),
            Some(entry(&one.key, Some(&two_id))),
        ]
    );
    for log in [&log_one, &log_two] {
        assert!(
            !log.lock().expect("unpoisoned").iter().any(|entry| entry.starts_with("save:settle"))
        );
    }
    let unknown = [&one.events, &two_events, &three_events]
        .into_iter()
        .flat_map(|events| interrupts_of(events))
        .filter(|(request, _)| request.outcome_unknown.is_some())
        .count();
    assert_eq!(unknown, 0);
    let settle = three_port.saved().into_iter().find_map(|save| match save {
        Save::Settle { entry } => Some(entry),
        _ => None,
    });
    let value = json!({ "date": date(), "ok": ok() });
    assert_eq!(
        settle,
        Some(JournalEntry {
            key: one.key.clone(),
            attempt: Some(two_id),
            outcome: Some(SettledOutcome::Returned { value, usage: None }),
        })
    );
}

/// Drives a run until `died` fires (the process dies): the run is then dropped, never resumed.
fn until_death(port: &SavePortDouble, mut run: RunHandle, died: oneshot::Receiver<()>) {
    let collecting = port.collect(&mut run).boxed();
    match block_on(future::select(collecting, died)) {
        Either::Left(_) => panic!("the run ended before the process died"),
        Either::Right(_) => {}
    }
}

/// A sender fired once, from a save answer.
fn trigger() -> (Fire, oneshot::Receiver<()>) {
    let (send, receive) = oneshot::channel();
    (Arc::new(Mutex::new(Some(send))), receive)
}

/// FR-MI4: given the durable run of FR-MI3 whose save port stops answering after the round-1
/// retry's begin (the process dies), a recovery with the journal holding that begin and the same
/// answers, and a run whose save port stops answering after round 1's ask returned, before the
/// interrupt save, recovered from its reply checkpoint, when the recoveries run and the
/// unknown-outcome request is then answered approved, then the first ends interrupted with an
/// unknown-outcome request for the same key, execute has run twice in total and not a third time,
/// and approved it runs once more with ctx.answer and ctx.carry undefined; the second ends
/// interrupted with an unknown-outcome request, not a re-run
#[test]
fn a_returned_ask_recovered() {
    let executions: Executions = Arc::default();
    let log: Arc<Mutex<Vec<String>>> = Arc::default();
    let one = round_one(&executions, &log);
    let approvals: Approvals = [(one.request_id.clone(), approved(date()))].into();

    let (fire, died) = trigger();
    let begun = Mutex::new(false);
    let dying_port = Arc::new(save_port().with_journal(vec![entry(&one.key, None)]).answering(
        move |save, _| {
            let mut begun = begun.lock().expect("unpoisoned");
            if !*begun {
                *begun = point(save) == "begin";
                return SaveAnswer::Ok;
            }
            if let Some(fire) = fire.lock().expect("unpoisoned").take() {
                fire.send(()).ok();
            }
            SaveAnswer::Never
        },
    ));
    until_death(
        &dying_port,
        publisher(vec![], &executions, &log)
            .resume(&one.state, approvals.clone(), durable(&dying_port))
            .expect("resumes"),
        died,
    );
    assert_eq!(executions.lock().expect("unpoisoned").len(), 2);

    let journal = vec![entry(&one.key, Some(&one.request_id))];
    let recovery_port = Arc::new(save_port().with_journal(journal.clone()));
    let recovered = collect(
        &recovery_port,
        publisher(vec![], &executions, &log)
            .resume(&one.state, approvals, durable(&recovery_port))
            .expect("resumes"),
    );
    assert_eq!(
        recovered.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None })
    );
    let (unknown, unknown_state) =
        interrupts_of(&recovered).into_iter().next().expect("an unknown-outcome request");
    assert_eq!(unknown.outcome_unknown, Some(OutcomeUnknown { key: one.key.clone() }));
    assert_eq!(executions.lock().expect("unpoisoned").len(), 2);

    let retry_port = Arc::new(save_port().with_journal(journal));
    let approvals: Approvals =
        [(unknown.request_id, ApprovalAnswer::Approved { input: None, content: None })].into();
    collect(
        &retry_port,
        publisher(vec![], &executions, &log)
            .resume(&unknown_state, approvals, durable(&retry_port))
            .expect("resumes"),
    );
    let executed = executions.lock().expect("unpoisoned").clone();
    assert_eq!(executed.len(), 3);
    assert_eq!((&executed[2].answer, &executed[2].carry), (&None, &None));
    assert_eq!(executed[2].idempotency_key, one.key);

    let lost: Executions = Arc::default();
    let (fire, lost_died) = trigger();
    let lost_port = Arc::new(save_port().answering(move |save, _| {
        if point(save) != "interrupt" {
            return SaveAnswer::Ok;
        }
        if let Some(fire) = fire.lock().expect("unpoisoned").take() {
            fire.send(()).ok();
        }
        SaveAnswer::Never
    }));
    until_death(
        &lost_port,
        publisher(vec![publish_turn()], &lost, &log)
            .run("Publish.", durable(&lost_port))
            .expect("the run starts"),
        lost_died,
    );
    assert_eq!(lost.lock().expect("unpoisoned").len(), 1);
    let reply = lost_port.saved().into_iter().find_map(|save| {
        let reply = point(&save) == "reply";
        match save {
            Save::Checkpoint { state, .. } if reply => Some(state),
            _ => None,
        }
    });
    let reply = reply.expect("a reply checkpoint");
    let key = format!("{}:1:0", reply.run_id);
    let from_reply_port = Arc::new(save_port().with_journal(vec![entry(&key, None)]));
    let from_reply = collect(
        &from_reply_port,
        publisher(vec![], &lost, &log)
            .resume(&reply, Approvals::new(), durable(&from_reply_port))
            .expect("resumes"),
    );
    assert_eq!(
        from_reply.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None })
    );
    let unknowns: Vec<_> = interrupts_of(&from_reply)
        .into_iter()
        .map(|(request, _)| request.outcome_unknown)
        .collect();
    assert_eq!(unknowns, [Some(OutcomeUnknown { key })]);
    assert_eq!(lost.lock().expect("unpoisoned").len(), 1);
}
