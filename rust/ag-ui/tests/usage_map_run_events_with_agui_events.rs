// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/map-run-events-with-agui-events.test.ts
//!
//! Task: turn a run's events, live or stored, into AG-UI events. `agui_events` is pure: the same
//! events and ids always give the same stream.

mod support;

use lugos_ag_ui::{
    AguiEvent, AguiInterrupt, RecordedInterrupts, RunFinishedOutcome, TokenUsage, agui_events,
};
use lugos_core::{Agent, AgentEvent, Budget, Decision, Middleware};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    EXPIRES_AT, Script, agent_options, count, done, events_of, failure, mapped, publish, reply,
    reply_using, requests_of, scripted_with, tool, types_of,
};

const CALL: (&str, &str, &str) = ("call-1", "lookup", "{}");

fn dictionary(script: Script, max_steps: u64, hooks: Middleware) -> Agent {
    let mut options = agent_options(vec![tool("lookup", json!({ "hits": 2 }))]);
    options.middleware = vec![hooks];
    scripted_with(script, Budget::new(max_steps), options).0
}

/// The events of `events` for a client's ids, with nothing recorded.
fn map(events: &[AgentEvent]) -> Vec<AguiEvent> {
    agui_events(events, "thread-1", "run-1", &RecordedInterrupts::new())
}

/// given the events of a run that streams text, calls a tool and answers, when aguiEvents maps them
/// twice, then both results are equal and each message, tool call and step is closed before the
/// next one opens
#[test]
fn each_message_tool_call_and_step_is_closed_before_the_next() {
    let script = vec![
        reply(&["Let me ", "look."], &[("call-1", "lookup", r#"{"word":"lugos"}"#)]),
        reply(&["Two entries."], &[]),
    ];
    let events = events_of(&dictionary(script, 4, Middleware::default()));

    let mapping = map(&events);

    assert_eq!(map(&events), mapping);
    let types = [
        "RUN_STARTED",
        "STEP_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END", // any event other than a text delta closes the open message
        "CUSTOM",           // lugos.usage, the model call's usage
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "TOOL_CALL_RESULT",
        "STEP_FINISHED", // a new step closes the open one
        "STEP_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "CUSTOM",
        "STEP_FINISHED",
        "RUN_FINISHED",
    ];
    assert_eq!(types_of(&mapped(&events)), types);
    assert_eq!(mapping[1], AguiEvent::StepStarted { step_name: "step-1".to_owned() });
    // The tool call streams its whole input, and its result is the JSON text the model receives.
    let tool_call_id = || "call-1".to_owned();
    let AguiEvent::ToolCallStart { tool_call_name, .. } = &mapping[7] else {
        panic!("{:?}", mapping[7]);
    };
    assert_eq!(tool_call_name, "lookup");
    let delta = r#"{"word":"lugos"}"#.to_owned();
    assert_eq!(mapping[8], AguiEvent::ToolCallArgs { tool_call_id: tool_call_id(), delta });
    assert_eq!(mapping[9], AguiEvent::ToolCallEnd { tool_call_id: tool_call_id() });
    let AguiEvent::ToolCallResult { message_id, content, .. } = &mapping[10] else {
        panic!("{:?}", mapping[10]);
    };
    assert_eq!((&**message_id, &**content), ("call-1-result", r#"{"hits":2}"#));
}

/// given runs that stop on max_steps, fail on a provider error, or report no usage, when they are
/// mapped, then RUN_FINISHED says cancelled with the stop reason, RUN_ERROR carries a generic
/// message and the code, and an estimated usage stays out of the totals
#[test]
fn how_a_run_ended() {
    let stopped = dictionary(vec![reply(&[], &[CALL])], 1, Middleware::default());
    let stopped = map(&events_of(&stopped));
    let Some(AguiEvent::RunFinished { outcome, metadata, .. }) = stopped.last() else {
        panic!("{:?}", stopped.last());
    };
    assert_eq!(outcome, &Some(RunFinishedOutcome::Cancelled));
    assert_eq!(json!(metadata), json!({ "lugos": { "stopReason": "max_steps" } }));

    let script = vec![reply(&[], &[CALL]), failure("SECRET upstream said 502", false)];
    let failed = map(&events_of(&dictionary(script, 4, Middleware::default())));
    // The error's message stays on the server; the client reads only its code.
    let error = AguiEvent::RunError {
        message: "The run failed (provider_error).".to_owned(),
        code: Some("provider_error".to_owned()),
        usage: Some(vec![TokenUsage { input_tokens: 10, output_tokens: 5 }]),
    };
    assert_eq!(failed.last(), Some(&error));
    assert!(!json!(failed).to_string().contains("SECRET"));

    let script = vec![reply_using(&["Hi."], &[], None)];
    let unmetered = mapped(&events_of(&dictionary(script, 4, Middleware::default())));
    let custom = unmetered.iter().find(|event| event["type"] == "CUSTOM").expect("a usage");
    assert_eq!(custom["name"], "lugos.usage");
    assert_eq!(custom["value"]["usage"]["estimated"], true);
    let last = unmetered.last().expect("a terminal event");
    assert_eq!(last["outcome"], json!({ "type": "success" }));
    assert_eq!(last.get("usage"), None);
}

/// given a stored event log whose run.error has no code, when it is replayed through aguiEvents,
/// then RUN_ERROR says only that the run failed and nothing follows it
#[test]
fn a_stored_error_with_no_code() {
    let log = json!([
        { "type": "run.started", "runId": "lugos-1", "agent": "dictionary" },
        { "type": "run.error", "error": { "name": "Error", "message": "SECRET stack trace" } },
        { "type": "run.finished", "stopReason": "end" },
    ]);
    let log: Vec<AgentEvent> = serde_json::from_value(log).expect("a stored log");
    let error = AguiEvent::RunError {
        message: "The run failed.".to_owned(),
        code: None,
        usage: Some(vec![TokenUsage { input_tokens: 0, output_tokens: 0 }]),
    };
    assert_eq!(map(&log)[1..], [error]);
}

/// given a reply that afterModel denies and a tool call that beforeTool denies, when the runs are
/// mapped, then only a reply with text that afterModel rejected is marked lugos.discarded, and the
/// denied tool call gets a result with the reason
#[test]
fn only_a_rejected_text_is_discarded() {
    let removing = || reply(&["I will remove it."], &[CALL]);
    let deny = |reason: &str| Decision::Deny { reason: reason.to_owned() };
    let discarded = |events: &[Value]| {
        events
            .iter()
            .filter(|event| event["name"] == "lugos.discarded")
            .cloned()
            .collect::<Vec<_>>()
    };

    // The client already showed the text: lugos.discarded tells it to strike that message out.
    let mut hooks = Middleware::default();
    hooks.after_model = Some(Arc::new(move |_, _| done(deny("Off topic."))));
    let first = mapped(&events_of(&dictionary(vec![removing()], 4, hooks)));
    let shown = first.iter().find(|event| event["type"] == "TEXT_MESSAGE_START").expect("a text");
    let expected = json!({
        "type": "CUSTOM",
        "name": "lugos.discarded",
        "value": { "messageId": shown["messageId"] },
    });
    assert_eq!(discarded(&first), [expected]);
    let last = first.last().expect("a terminal event");
    assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "denied" } }));
    assert!(!json!(first).to_string().contains("Off topic."));

    let mut hooks = Middleware::default();
    hooks.before_tool = Some(Arc::new(move |_, _| done(deny("Not allowed."))));
    let script = vec![removing(), reply(&["I may not."], &[])];
    let second = mapped(&events_of(&dictionary(script, 4, hooks)));
    assert!(discarded(&second).is_empty());
    let result = second.iter().find(|event| event["type"] == "TOOL_CALL_RESULT");
    let result = result.expect("a result");
    assert_eq!(result["toolCallId"], "call-1");
    assert!(result["content"].to_string().contains("Not allowed."));
    assert_eq!(second.last().map(|last| &last["result"]), Some(&json!("I may not.")));

    // A reply with no text that after_model denies discards nothing: the earlier text stands.
    let mut hooks = Middleware::default();
    hooks.after_model = Some(Arc::new(move |ctx, _| {
        done(if ctx.step == 2 { deny("No.") } else { Decision::Proceed })
    }));
    let script = vec![removing(), reply(&[], &[("call-2", "lookup", "{}")])];
    let third = mapped(&events_of(&dictionary(script, 4, hooks)));
    assert!(discarded(&third).is_empty());
    assert!(third.iter().all(|event| event["toolCallId"] != "call-2"));
}

/// given the stored events of a run paused on an approval, and of another paused by beforeModel,
/// when aguiEvents maps them, the first with its recorded expiry, then each RUN_FINISHED lists one
/// interrupt per request with its id, reason, expiry and effect, and neither carries the
/// instructions of the agent
#[test]
fn a_paused_run_lists_its_interrupts() {
    let mut options = agent_options(vec![publish()]);
    options.instructions = Some("SECRET instructions".to_owned());
    let script = vec![reply(&[], &[("call-1", "publish", "{}")])];
    let events = events_of(&scripted_with(script, Budget::new(2), options).0);
    let [request] = &requests_of(&events)[..] else { panic!("not one request") };

    // The last argument gives the expiry your store recorded for each request, by its id.
    let recorded = RecordedInterrupts::from([(request.request_id.clone(), EXPIRES_AT.to_owned())]);
    let mapping = agui_events(&events, "thread-1", "run-1", &recorded);

    let Some(AguiEvent::RunFinished { outcome, result, usage, metadata, .. }) = mapping.last()
    else {
        panic!("{:?}", mapping.last());
    };
    let interrupt = AguiInterrupt {
        id: request.request_id.clone(),
        reason: "tool_approval".to_owned(),
        message: Some(request.reason.clone()),
        tool_call_id: Some("call-1".to_owned()),
        response_schema: None,
        expires_at: Some(EXPIRES_AT.to_owned()),
        metadata: json!({ "lugos": { "effect": "write" } }).as_object().cloned(),
    };
    assert_eq!(outcome, &Some(RunFinishedOutcome::Interrupt { interrupts: vec![interrupt] }));
    assert_eq!(result, &None);
    assert_eq!(usage, &Some(vec![TokenUsage { input_tokens: 10, output_tokens: 5 }]));
    assert_eq!(json!(metadata), json!({ "lugos": { "stopReason": "interrupted" } }));
    assert!(!json!(mapping).to_string().contains("SECRET"));

    // A middleware interrupt asks about no tool call: reason approval, no effect, no expiry here.
    let mut hooks = Middleware::default();
    let ask = || Decision::Interrupt { reason: "Check first.".to_owned() };
    hooks.before_model = Some(Arc::new(move |_| done(ask())));
    let checked = mapped(&events_of(&dictionary(Vec::new(), 2, hooks)));
    let interrupts = &checked.last().expect("a terminal event")["outcome"]["interrupts"];
    assert!(interrupts[0]["id"].is_string());
    assert_eq!(interrupts[0]["reason"], "approval");
    assert_eq!(interrupts[0]["message"], "Check first.");
    assert!(!interrupts.to_string().contains("toolCallId"));
    assert_eq!(count(&checked, "RUN_FINISHED"), 1);
}
