// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/acceptance/rounds.test.ts
//!
//! `INPUT_REQUIRED` is a returned ask (ADR 0011, section 9): FR-A2A6 to FR-A2A8, against the
//! in-process server, each resume going through JSON as a restarted process reads its state.

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalAnswer, Elicitation, RunOptions, SerializedRunState, StopReason, Tool};
use lugos_hitl::parse_elicitation;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::Arc;
use support::{
    AGENT_URL, Keys, QUESTIONS, Scripted, TckExecutor, TestTransport, a2a_server, agent_card,
    call_turn, code_of, keyed, resume_approved, run, scripted_agent, text_turn, through_json,
    tool_results_in,
};

fn form() -> Value {
    json!({
        "type": "object",
        "properties": { "reply": { "type": "string", "title": "Reply" } },
        "required": ["reply"],
    })
}

/// A server, its test transport, and a fresh connection to it for each process.
struct Remote {
    executor: Arc<TckExecutor>,
    wire: Arc<TestTransport>,
    keys: Keys,
}

impl Remote {
    fn new(executor: Arc<TckExecutor>) -> Self {
        let wire = TestTransport::new(a2a_server(
            agent_card(json!({})),
            executor.clone(),
            None,
            AGENT_URL,
        ));
        Self { executor, wire, keys: Keys::default() }
    }

    fn connect(&self, max_rounds: u32) -> Arc<dyn Tool> {
        let mut options = lugos_a2a::A2aOptions::new(AGENT_URL, self.wire.clone());
        options.name = Some("weather".to_owned());
        options.max_rounds = max_rounds;
        let connection = block_on(lugos_a2a::connect_a2a(options)).expect("connected");
        keyed(connection.tool, &self.keys)
    }
}

/// A first run that interrupted: its agent and model, and its state.
fn interrupted(tool: Arc<dyn Tool>, message: &str) -> (Scripted, SerializedRunState) {
    let scripted =
        scripted_agent(vec![tool], vec![call_turn("weather", json!(message)), text_turn("Done.")]);
    let result = run(&scripted.agent, "Ask the remote agent.");
    assert_eq!(result.stop_reason, Some(StopReason::Interrupted));
    (scripted, result.state.expect("interrupted"))
}

fn carry_of(state: &SerializedRunState) -> Value {
    let request = serde_json::to_value(&state.approvals[0]).expect("JSON");
    request["carry"].clone()
}

fn with_carry(state: &SerializedRunState, carry: Value) -> SerializedRunState {
    let mut json = serde_json::to_value(state).expect("JSON");
    for request in json["approvals"].as_array_mut().expect("approvals") {
        request["carry"] = carry.clone();
    }
    serde_json::from_value(json).expect("a state")
}

/// Resumes `state` in a new process whose model ends the run; the tool results.
fn resumed_in(tool: Arc<dyn Tool>, state: &SerializedRunState, content: Value) -> Vec<Value> {
    let scripted = scripted_agent(vec![tool], vec![text_turn("Done.")]);
    resume_approved(&scripted.agent, state, content);
    tool_results_in(&scripted.model, 0)
}

/// FR-A2A6: given the server’s executor answering tck-input-required with TASK_STATE_INPUT_REQUIRED
/// and the status message Which city?, and another answering it with a status message holding only
/// a data part, when a run calls the tool, then the run ends interrupted with one request holding
/// elicitation { message: Which city?, requestedSchema } with ADR 0011, section 9’s form, and carry
/// { taskId, contextId, round: 1 } with the server’s ids; the form passes @lugos/hitl’s
/// parseElicitation; no tool result reached the model; the second gives the message The remote
/// agent weather needs more input.
#[test]
fn asks() {
    let asking = Remote::new(TckExecutor::new());
    let (scripted, state) = interrupted(asking.connect(10), "tck-input-required weather");
    let seen = asking.executor.seen();
    assert_eq!(state.approvals.len(), 1);
    let expected = Elicitation {
        message: "Which city?".to_owned(),
        requested_schema: form().as_object().cloned().expect("an object"),
    };
    assert_eq!(state.approvals[0].elicitation.as_ref(), Some(&expected));
    assert_eq!(
        carry_of(&state),
        json!({ "taskId": seen[0].task_id, "contextId": seen[0].context_id, "round": 1 })
    );
    let asked = json!({ "message": "Which city?", "requestedSchema": form() });
    assert_eq!(parse_elicitation(&asked), Ok(expected));
    assert_eq!(scripted.model.requests().len(), 1);
    assert_eq!(tool_results_in(&scripted.model, 0), Vec::<Value>::new());

    let data_only = Remote::new(TckExecutor::asking(json!([{ "data": { "field": "city" } }])));
    let (_, second) = interrupted(data_only.connect(10), "tck-input-required weather");
    let message = second.approvals[0].elicitation.as_ref().map(|e| e.message.clone());
    assert_eq!(message.as_deref(), Some("The remote agent weather needs more input."));
}

/// FR-A2A7: given the interrupt of FR-A2A6, when its state goes through JSON, a new connectA2a and
/// a new agent are built, and the run is resumed approved with content: { reply: Paris }, then one
/// new SendMessage is sent, with the task’s taskId and contextId, role ROLE_USER, one part { text:
/// Paris } and messageId <idempotencyKey>:1; the executor saw it on the same task; the task
/// completes, the model’s next request holds the value, and the run ends end
#[test]
fn resumes() {
    let asking = Remote::new(TckExecutor::new());
    let (_, state) = interrupted(asking.connect(10), "tck-input-required weather");
    let restored = through_json(&state);
    let scripted = scripted_agent(vec![asking.connect(10)], vec![text_turn("Done.")]);
    let result = resume_approved(&scripted.agent, &restored, json!({ "reply": "Paris" }));

    let seen = asking.executor.seen();
    let keys = asking.keys.lock().expect("unpoisoned").clone();
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0], keys[1]);
    let messages = asking.wire.messages();
    assert_eq!(messages.len(), 2);
    assert_eq!(
        messages[1],
        json!({
            "messageId": format!("{}:1", keys[0]), "taskId": seen[0].task_id, "contextId": seen[0].context_id,
            "role": "ROLE_USER", "parts": [{ "text": "Paris" }],
        })
    );
    assert_eq!(
        (seen[1].follow_up, &seen[1].task_id, seen[1].text.as_str()),
        (true, &seen[0].task_id, "Paris")
    );
    let output = json!({ "text": "It is sunny in Paris.", "taskId": seen[0].task_id, "contextId": seen[0].context_id });
    assert_eq!(
        tool_results_in(&scripted.model, 0),
        [
            json!({ "type": "tool-result", "callId": "call-1", "name": "weather", "kind": "value", "output": output })
        ]
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));
}

/// FR-A2A8: given tck-multi-turn (ACTS CORE-MULTI-001: two asks, then completion); the same with
/// maxRounds: 1; the interrupt of FR-A2A6 resumed denied with a reason; the same resumed approved
/// with contents { reply: 3 }, {}, { reply: x, other: 1 } and Paris, written to the state without
/// the desk; the same resumed approved with { reply: Paris } after its request’s carry was replaced
/// in the state by { taskId: 1, contextId: c, round: 1 }, { taskId: t, round: 1 } and { taskId: t,
/// contextId: c, round: 0.5 }, when the runs resume each time they interrupt, then multi-turn
/// completes after two resumes, with messageIds <key>:0, <key>:1 and <key>:2 on the same task and
/// round 1 then 2 in the carries; with maxRounds: 1 the second ask ends the tool call tool_failed
/// with no interrupt; the denial reaches the model as denied and no request is sent; each invalid
/// content ends the tool call input_invalid and each malformed carry ends it tool_failed, and no
/// request is sent
#[test]
fn multi_turn_and_refusals() {
    // CORE-MULTI-001: two asks, two resumes, one task.
    let multi = Remote::new(TckExecutor::new());
    let (_, first) = interrupted(multi.connect(10), "tck-multi-turn weather");
    let (mut asked, mut rounds, mut state, mut last) = (vec![], vec![], Some(first), None);
    for reply in ["Paris", "Monday"] {
        let current = state.take().expect("a state");
        asked.push(
            current.approvals[0]
                .elicitation
                .as_ref()
                .map(|e| e.message.clone())
                .unwrap_or_default(),
        );
        rounds.push(carry_of(&current)["round"].clone());
        let script = if reply == "Paris" { vec![] } else { vec![text_turn("Done.")] };
        let next = scripted_agent(vec![multi.connect(10)], script);
        let result = resume_approved(&next.agent, &current, json!({ "reply": reply }));
        let expected = if reply == "Monday" { StopReason::End } else { StopReason::Interrupted };
        assert_eq!(result.stop_reason, Some(expected));
        state = result.state;
        last = Some(next);
    }
    assert_eq!(asked, QUESTIONS);
    assert_eq!(rounds, [json!(1), json!(2)]);
    let key = multi.keys.lock().expect("unpoisoned")[0].clone();
    let ids: Vec<Value> = multi.wire.messages().iter().map(|m| m["messageId"].clone()).collect();
    assert_eq!(
        ids,
        [json!(format!("{key}:0")), json!(format!("{key}:1")), json!(format!("{key}:2"))]
    );
    let tasks: BTreeSet<String> =
        multi.executor.seen().into_iter().map(|seen| seen.task_id).collect();
    assert_eq!(tasks.len(), 1);
    let done = tool_results_in(&last.expect("a last run").model, 0);
    assert_eq!(done[0]["kind"], "value");
    assert_eq!(done[0]["output"]["text"], "It is sunny in Paris on Monday.");

    // max_rounds 1: the second ask is a tool_failed value, not an interrupt.
    let bounded = Remote::new(TckExecutor::new());
    let (_, once) = interrupted(bounded.connect(1), "tck-multi-turn weather");
    let capped = scripted_agent(vec![bounded.connect(1)], vec![text_turn("Done.")]);
    let ended = resume_approved(&capped.agent, &once, json!({ "reply": "Paris" }));
    assert_eq!(ended.stop_reason, Some(StopReason::End));
    let results = tool_results_in(&capped.model, 0);
    assert_eq!(code_of(&results[0]).as_deref(), Some("tool_failed"));

    // Denied, invalid answers and malformed carries: nothing is sent.
    let quiet = Remote::new(TckExecutor::new());
    let (_, ask) = interrupted(quiet.connect(10), "tck-input-required weather");
    let sent = quiet.wire.messages().len();
    let denying = scripted_agent(vec![quiet.connect(10)], vec![text_turn("Done.")]);
    let restored = through_json(&ask);
    let denied = ApprovalAnswer::Denied { reason: Some("Not now.".to_owned()), action: None };
    let denials =
        restored.approvals.iter().map(|r| (r.request_id.clone(), denied.clone())).collect();
    let handle = denying.agent.resume(&restored, denials, RunOptions::default()).expect("resumes");
    assert_eq!(block_on(handle.result()).stop_reason, Some(StopReason::End));
    let kinds: Vec<Value> =
        tool_results_in(&denying.model, 0).iter().map(|r| r["kind"].clone()).collect();
    assert_eq!(kinds, [json!("denied")]);

    for content in
        [json!({ "reply": 3 }), json!({}), json!({ "reply": "x", "other": 1 }), json!("Paris")]
    {
        let results = resumed_in(quiet.connect(10), &ask, content.clone());
        assert_eq!(code_of(&results[0]).as_deref(), Some("input_invalid"), "{content}");
    }
    let malformed = [
        json!({ "taskId": 1, "contextId": "c", "round": 1 }),
        json!({ "taskId": "t", "round": 1 }),
        json!({ "taskId": "t", "contextId": "c", "round": 0.5 }),
    ];
    for carry in malformed {
        let results = resumed_in(
            quiet.connect(10),
            &with_carry(&ask, carry.clone()),
            json!({ "reply": "Paris" }),
        );
        assert_eq!(code_of(&results[0]).as_deref(), Some("tool_failed"), "{carry}");
    }
    assert_eq!(quiet.wire.messages().len(), sent);
}
