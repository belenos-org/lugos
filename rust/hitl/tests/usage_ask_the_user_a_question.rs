// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/ask-the-user-a-question.test.ts
//!
//! Task: let the model ask the user a question through a form, as MCP's elicitation does, and give
//! the model the answer. This file shows who may answer, the answers the desk refuses, a declined
//! or cancelled question, and a question asked next to a tool call that needs approval.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Approvals, RunOptions, StopReason, ToolResultKind};
use lugos_hitl::{
    AnswerOutcome, AskToolOptions, RecordOptions, ResumeReadiness, ask_tool, memory_approval_store,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    Stub, agent, answer, collect, desk, inputs, is_config_error, requests, results, turn,
};

const DAY: u64 = 86_400_000;

/// The form the model sends: which edition, and an optional note.
fn question() -> Value {
    json!({
        "message": "Which edition?",
        "requestedSchema": {
            "type": "object",
            "properties": { "edition": { "type": "integer", "minimum": 1 }, "note": { "type": "string" } },
            "required": ["edition"],
        },
    })
}

/// A run whose model asks the question and calls `publish` in the same step, then answers.
struct Asked {
    agent: lugos_core::Agent,
    model: Arc<FakeModel>,
    events: Vec<AgentEvent>,
    ran: Arc<Mutex<Vec<Value>>>,
    ask: String,
    publish: String,
    run_id: String,
}

fn ask_and_publish(prefix: &str) -> Asked {
    let ran = Arc::default();
    let publish = Stub::new("publish").described("Publishes the review.").recording(&ran);
    let model = Arc::new(fake_model(vec![
        turn(json!([
            { "type": "tool-call", "callId": "call-1", "name": "ask", "input": question().to_string() },
            { "type": "tool-call", "callId": "call-2", "name": "publish", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Published the second edition." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]));
    let tools = vec![ask_tool(AskToolOptions::default()), publish.tool()];
    let agent = agent("reviewer", tools, model.clone(), 4, prefix);
    let events = collect(agent.run("Publish the review.", RunOptions::default()));
    let id_of = |tool: &str| {
        requests(&events)
            .into_iter()
            .find(|r| r.call.as_ref().is_some_and(|call| call.name == tool))
            .map(|r| r.request_id)
            .unwrap_or_default()
    };
    let (ask, publish) = (id_of("ask"), id_of("publish"));
    Asked { agent, model, events, ran, ask, publish, run_id: format!("{prefix}1") }
}

/// The output of the `ask` tool call that the model receives in its next request.
fn ask_output_seen_by(model: &FakeModel) -> Value {
    let request = model.requests().pop().expect("a model request");
    let messages = serde_json::to_value(&request.messages).expect("JSON");
    messages
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| message["role"] == "tool")
        .flat_map(|message| message["content"].as_array().cloned().unwrap_or_default())
        .find(|part| part["name"] == "ask")
        .map(|part| part["output"].clone())
        .unwrap_or(Value::Null)
}

fn recording() -> RecordOptions {
    let mut options = RecordOptions::new(["editor"], DAY);
    options.asker = Some("alice".to_owned());
    options
}

fn json_of(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("JSON")
}

fn ready_parts(readiness: &ResumeReadiness) -> (lugos_core::SerializedRunState, Approvals) {
    let ResumeReadiness::Ready { resume, approvals, .. } = readiness else {
        panic!("not ready: {}", support::readiness_json(readiness))
    };
    (resume.clone(), approvals.clone())
}

/// FR-ASK4: given a question for alice next to an approval, when it is recorded, answered and
/// resumed, then it goes to alice alone (no asker throws), the answer is accepted, repeats or
/// conflicts and reaches the model, bad or no content is invalid, a decline is denied, bob
/// forbidden, refusals pending
#[test]
fn a_question_goes_to_its_asker() {
    let store = Arc::new(memory_approval_store());
    let desk = desk(store, Arc::new(fixed_clock(1_000, 0)));

    // Recording: a question belongs to the user it asks, whatever `assignees` says.
    let first = ask_and_publish("a-");
    let elsewhere =
        support::desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let error = block_on(elsewhere.record(&first.events, &RecordOptions::new(["editor"], DAY)))
        .expect_err("no asker");
    assert!(is_config_error(&error), "{error}");
    block_on(desk.record(&first.events, &recording())).expect("recorded");
    let read = json_of(block_on(desk.get(&first.ask)).expect("read"));
    assert_eq!(
        [&read["elicitation"], &read["assignees"], &read["status"]],
        [&question(), &json!(["alice"]), &json!("pending")]
    );
    let approval = json_of(block_on(desk.get(&first.publish)).expect("read"));
    assert_eq!(
        [&approval["assignees"], &approval["status"]],
        [&json!(["editor"]), &json!("pending")]
    );
    assert!(approval.get("elicitation").is_none());
    let queue = block_on(desk.queue("alice")).expect("queued");
    assert_eq!(queue.into_iter().map(|r| r.request_id).collect::<Vec<_>>(), [first.ask.clone()]);

    // Answering: the content must fit the form; the same answer twice is one answer.
    let content = json!({ "edition": 2, "note": "ok" });
    let given = json!({ "answer": "approved", "content": content });
    let accepted = block_on(desk.answer(&first.ask, answer("alice", given.clone()))).expect("ok");
    let AnswerOutcome::Ok { record } = &accepted else { panic!("ok") };
    let fields = json_of(record);
    assert_eq!(
        [&fields["status"], &fields["content"], &fields["action"], &fields["answeredBy"]],
        [&json!("approved"), &content, &json!("accept"), &json!("alice")]
    );
    assert_eq!(block_on(desk.answer(&first.ask, answer("alice", given))).expect("ok"), accepted);
    let other = json!({ "answer": "approved", "content": { "edition": 3 } });
    let conflict = block_on(desk.answer(&first.ask, answer("alice", other))).expect("ok");
    assert_eq!(conflict, AnswerOutcome::Conflict { record: record.clone() });

    // Resuming: the model receives MCP's result, and the approved tool runs.
    block_on(desk.answer(&first.publish, answer("editor", json!({ "answer": "approved" }))))
        .expect("ok");
    let (state, approvals) =
        ready_parts(&block_on(desk.resume_options(&first.run_id, None)).expect("read"));
    let resumed = collect(first.agent.resume(&state, approvals, RunOptions::default()));
    assert_eq!(support::stop_reason_of(&resumed), Some(StopReason::End));
    assert_eq!(inputs(&first.ran).len(), 1);
    assert_eq!(ask_output_seen_by(&first.model), json!({ "action": "accept", "content": content }));

    // Invalid answers write nothing.
    let second = ask_and_publish("b-");
    block_on(desk.record(&second.events, &recording())).expect("recorded");
    let wrong_type = json!({ "answer": "approved", "content": { "edition": "two" } });
    assert_eq!(
        block_on(desk.answer(&second.ask, answer("alice", wrong_type))).expect("ok"),
        AnswerOutcome::Invalid
    );
    let empty = json!({ "answer": "approved" });
    assert_eq!(
        block_on(desk.answer(&second.ask, answer("alice", empty))).expect("ok"),
        AnswerOutcome::Invalid
    );
    let read = block_on(desk.get(&second.ask)).expect("read").expect("a record");
    assert_eq!((json_of(read.status), read.version), (json!("pending"), 0));

    // Declining is a denial with MCP's action.
    let third = ask_and_publish("c-");
    block_on(desk.record(&third.events, &recording())).expect("recorded");
    let decline = json!({ "answer": "denied", "action": "decline" });
    block_on(desk.answer(&third.ask, answer("alice", decline))).expect("ok");
    let read = json_of(block_on(desk.get(&third.ask)).expect("read"));
    assert_eq!(
        [&read["status"], &read["action"], &read["reason"]],
        [&json!("denied"), &json!("decline"), &json!("declined")]
    );

    // Only the asker may answer; anyone else is forbidden and writes nothing.
    let fourth = ask_and_publish("d-");
    block_on(desk.record(&fourth.events, &recording())).expect("recorded");
    let bobs = json!({ "answer": "approved", "content": { "edition": 1 } });
    assert_eq!(
        block_on(desk.answer(&fourth.ask, answer("bob", bobs))).expect("ok"),
        AnswerOutcome::Forbidden
    );
    let read = block_on(desk.get(&fourth.ask)).expect("read").expect("a record");
    assert_eq!((json_of(read.status), read.version), (json!("pending"), 0));
}

/// given a question cancelled by the user, and another denied with a reason, when each run resumes,
/// then the ask tool call is denied with reason cancelled and action cancel, or with the reason given
#[test]
fn a_cancelled_or_denied_question() {
    for (given, expected) in [
        (
            json!({ "answer": "denied", "action": "cancel" }),
            json!({ "answer": "denied", "reason": "cancelled", "action": "cancel" }),
        ),
        (
            json!({ "answer": "denied", "reason": "Not now." }),
            json!({ "answer": "denied", "reason": "Not now." }),
        ),
    ] {
        let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
        let run = ask_and_publish("e-");
        block_on(desk.record(&run.events, &recording())).expect("recorded");
        block_on(desk.answer(&run.ask, answer("alice", given))).expect("ok");
        block_on(desk.answer(&run.publish, answer("editor", json!({ "answer": "denied" }))))
            .expect("ok");
        let (state, approvals) =
            ready_parts(&block_on(desk.resume_options(&run.run_id, None)).expect("read"));
        assert_eq!(json_of(&approvals[&run.ask]), expected);
        let resumed = collect(run.agent.resume(&state, approvals, RunOptions::default()));
        let result =
            results(&resumed).into_iter().find(|r| r.name == "ask").expect("an ask result");
        assert_eq!(result.kind, ToolResultKind::Denied);
        assert_eq!(result.output, json!({ "code": "denied", "message": expected["reason"] }));
    }
}

/// given answers that do not fit their request, when they are written, then content or an action on
/// a tool approval, and an edited input on a question, are invalid
#[test]
fn answers_that_do_not_fit_are_invalid() {
    let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(1_000, 0)));
    let run = ask_and_publish("f-");
    block_on(desk.record(&run.events, &recording())).expect("recorded");
    let misfits = [
        (&run.publish, "editor", json!({ "answer": "approved", "content": { "edition": 1 } })),
        (&run.publish, "editor", json!({ "answer": "denied", "action": "cancel" })),
        (
            &run.ask,
            "alice",
            json!({ "answer": "approved", "input": {}, "content": { "edition": 1 } }),
        ),
    ];
    for (request_id, actor, given) in misfits {
        let outcome = block_on(desk.answer(request_id, answer(actor, given.clone()))).expect("ok");
        assert_eq!(outcome, AnswerOutcome::Invalid, "{given}");
    }
}

/// given an application that resumes without the desk, when the ask tool call resumes with content
/// its form refuses, then the tool checks it again and the model receives an input_invalid result
#[test]
fn the_ask_tool_checks_the_answer_again() {
    let run = ask_and_publish("g-");
    let state = support::state_of(&run.events);
    let approvals: Approvals = support::from_json(json!({
        run.ask.clone(): { "answer": "approved", "content": { "edition": 0 } },
        run.publish.clone(): { "answer": "denied" },
    }));
    let resumed = collect(run.agent.resume(&state, approvals, RunOptions::default()));
    assert_eq!(support::stop_reason_of(&resumed), Some(StopReason::End));
    assert_eq!(ask_output_seen_by(&run.model)["code"], "input_invalid");
}

/// given askTool with its own name and description, when an agent offers it, then the model sees
/// that name, the tool only reads, and the default description warns against asking for secrets
#[test]
fn the_ask_tool_takes_its_own_name_and_description() {
    let mut options = AskToolOptions::default();
    options.name = "clarify".to_owned();
    options.description = "Ask the reader.".to_owned();
    let clarify = ask_tool::<()>(options);
    assert_eq!(
        (clarify.spec().name.as_str(), clarify.spec().description.as_str()),
        ("clarify", "Ask the reader.")
    );
    assert_eq!(clarify.effect(), lugos_core::Effect::Read);
    let ask = ask_tool::<()>(AskToolOptions::default());
    assert_eq!(ask.spec().name, "ask");
    assert!(ask.spec().description.contains("passwords, API keys, access tokens or payment"));
}
