// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/mapping.test.ts
//!
//! The AG-UI mapping and its SSE framing (ADR 0006, sections 3 and 4): FR-AG1 to FR-AG3. The
//! official client is the reference's; here the tests check every frame against the vendored
//! schema and the sequence that client verifies.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future;
use futures::stream::StreamExt;
use lugos_ag_ui::{AguiHandlerOptions, agui_handler};
use lugos_core::{
    AbortController, Agent, AgentEvent, Budget, Decision, Middleware, RunOptions, RunResult,
    StopReason, Tool, define_agent,
};
use lugos_testing::FakeModel;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Script, SlowModel, Tasks, agent_options, client_run_with, count, crashing, events_of, failure,
    header, mapped, reply, reply_using, run_body, schema, scripted, scripted_with, serve_once,
    tool, types_of, verify,
};

const DELTAS: [&str; 5] =
    ["Line one\n\nline two", "\r\n", "a\u{2028}b", "data: not a frame", "café 🌍 日本語"];

fn lookup() -> Arc<dyn Tool> {
    tool("lookup", json!({ "ok": true }))
}

fn first_run() -> Agent {
    let script = vec![
        reply(&DELTAS, &[("call-1", "lookup", r#"{"q":"x"}"#)]),
        reply_using(&["Done."], &[], Some((20, 3))),
    ];
    scripted(script, vec![tool("lookup", json!({ "hits": 2 }))]).0
}

/// What `RUN_FINISHED` and `RUN_ERROR` carry as `usage` for the run's result.
fn usage_of(result: &RunResult) -> Value {
    let usage = &result.usage;
    json!([{ "inputTokens": usage.input_tokens, "outputTokens": usage.output_tokens }])
}

/// FR-AG1: given a scripted run with client ids t1 and r1, whose first reply streams awkward text
/// and calls a tool and whose second ends, and a variant without usage, when aguiEvents maps it
/// twice and it is served and read by the client, then the mappings are identical and ordered,
/// carry both run ids, each model call's usage, a success with the output and RunResult's usage,
/// pass the schema, are framed one per data line, and the client completes
#[test]
fn fr_ag1_a_run_maps_to_one_ordered_stream() {
    let events = events_of(&first_run());
    let mapping = mapped(&events);
    assert_eq!(mapped(&events), mapping);
    let mut types = vec!["RUN_STARTED", "STEP_STARTED", "TEXT_MESSAGE_START"];
    types.extend(DELTAS.map(|_| "TEXT_MESSAGE_CONTENT"));
    types.extend(["TEXT_MESSAGE_END", "CUSTOM", "TOOL_CALL_START", "TOOL_CALL_ARGS"]);
    types.extend(["TOOL_CALL_END", "TOOL_CALL_RESULT", "STEP_FINISHED", "STEP_STARTED"]);
    types.extend(["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "CUSTOM"]);
    types.extend(["STEP_FINISHED", "RUN_FINISHED"]);
    assert_eq!(types_of(&mapping), types);
    let Some(AgentEvent::RunStarted { run_id, .. }) = events.first() else {
        panic!("the run did not start");
    };
    let started = json!({
        "type": "RUN_STARTED",
        "threadId": "t1",
        "runId": "r1",
        "protocolVersion": "1.0",
        "metadata": { "lugos": { "runId": run_id } },
    });
    assert_eq!(mapping[0], started);
    let usages = events.iter().filter_map(|event| match event {
        AgentEvent::Usage { usage } => {
            Some(json!({ "type": "CUSTOM", "name": "lugos.usage", "value": { "usage": usage } }))
        }
        _ => None,
    });
    let customs = mapping.iter().filter(|event| event["type"] == "CUSTOM").cloned();
    assert_eq!(customs.collect::<Vec<_>>(), usages.collect::<Vec<_>>());
    let result = RunResult::from_events(&events);
    assert!(!result.usage.estimated);
    let finished = json!({
        "type": "RUN_FINISHED",
        "threadId": "t1",
        "runId": "r1",
        "outcome": { "type": "success" },
        "result": result.output,
        "usage": usage_of(&result),
        "metadata": { "lugos": { "stopReason": "end" } },
    });
    assert_eq!(mapping.last(), Some(&finished));

    let unreported = events_of(&scripted(vec![reply_using(&["Hi."], &[], None)], Vec::new()).0);
    assert!(RunResult::from_events(&unreported).usage.estimated);
    let variant = mapped(&unreported);
    let last = variant.last().expect("a terminal event");
    assert_eq!((&last["type"], last.get("usage")), (&json!("RUN_FINISHED"), None));
    for event in mapping.iter().chain(&variant) {
        assert!(schema::is_event(event), "{event}");
    }

    let tasks = Tasks::default();
    let serve = agui_handler(AguiHandlerOptions::new(first_run(), support::start, tasks.spawn()));
    let response = tasks.block_on(support::post(&serve, &run_body("r1")));
    assert_eq!(header(&response, "content-type"), Some("text/event-stream"));
    assert_eq!(header(&response, "cache-control"), Some("no-cache"));
    let text = tasks.block_on(support::read_text(response.body));
    let framed: Vec<String> = mapping.iter().map(|event| format!("data: {event}\n\n")).collect();
    assert_eq!(text, framed.concat());

    let client = serve_once(first_run());
    assert_eq!(client.events, mapping);
    assert_eq!(client.last()["result"], "Done.");
    let texts = client.events.iter().filter(|event| event["type"] == "TEXT_MESSAGE_CONTENT");
    assert_eq!(texts.last().map(|event| &event["delta"]), Some(&json!("Done.")));
}

const CALL: (&str, &str, &str) = ("call-1", "lookup", "{}");

/// Runs ending with each stop reason that AG-UI calls cancelled; `abort` stops the run.
fn cancelling(reason: StopReason, abort: &AbortController) -> Agent {
    let looking = || vec![reply(&["Looking."], &[CALL]), reply(&["Never."], &[])];
    let options = || agent_options(vec![lookup()]);
    match reason {
        StopReason::MaxSteps => scripted_with(looking(), Budget::new(1), options()).0,
        StopReason::Budget => {
            let mut budget = Budget::new(5);
            budget.max_input_tokens = Some(300);
            scripted_with(looking(), budget, options()).0
        }
        StopReason::Aborted => {
            let model = SlowModel { after_delta: Some(abort.clone()), ..SlowModel::default() };
            define_agent(Arc::new(model), Budget::new(5), options()).expect("an agent")
        }
        _ => {
            let mut deny = Middleware::default();
            deny.after_model = Some(Arc::new(|_, _| {
                let reason = "Not this.".to_owned();
                future::ready(Ok(Decision::Deny { reason })).boxed()
            }));
            let mut options = options();
            options.middleware = vec![deny];
            scripted_with(looking(), Budget::new(5), options).0
        }
    }
}

/// The run ends cancelled with `reason`, after closing every message and step it opened.
fn expect_cancelled(events: &[Value], reason: StopReason) {
    verify(events);
    assert!(count(events, "TEXT_MESSAGE_START") > 0 && count(events, "STEP_STARTED") > 0);
    assert_eq!(count(events, "TEXT_MESSAGE_END"), count(events, "TEXT_MESSAGE_START"));
    assert_eq!(count(events, "STEP_FINISHED"), count(events, "STEP_STARTED"));
    let last = events.last().expect("a terminal event");
    assert_eq!(last["type"], "RUN_FINISHED");
    assert_eq!(last["outcome"], json!({ "type": "cancelled" }));
    assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": reason } }));
}

const SENTINEL: &str = "SENTINEL-provider-internals-7f3a";

fn failing_run(request_sent: bool) -> Agent {
    let script: Script = vec![reply(&["Looking."], &[CALL]), failure(SENTINEL, request_sent)];
    scripted(script, vec![lookup()]).0
}

/// FR-AG2: given runs ending with max_steps, budget, aborted during a text stream and denied, a run
/// whose second model call fails unsent with a sentinel and provider_error, and a variant that
/// fails sent without usage, when they are mapped and served, then the first four end cancelled
/// with their stop reason after closing every message and step, the failure ends with a fixed
/// RUN_ERROR carrying RunResult usage and nothing after it and no sentinel, the variant has no
/// usage, and the client completes each stream
#[test]
fn fr_ag2_a_stopped_or_failed_run_closes_what_it_opened() {
    let reasons =
        [StopReason::MaxSteps, StopReason::Budget, StopReason::Aborted, StopReason::Denied];
    for reason in reasons {
        let abort = AbortController::new();
        let mut options = RunOptions::default();
        options.signal = Some(abort.signal());
        let run = cancelling(reason, &abort).run("Question", options).expect("a run");
        expect_cancelled(&mapped(&block_on(run.collect::<Vec<_>>())), reason);

        let (tasks, request) = (Tasks::default(), AbortController::new());
        let agent = cancelling(reason, &request);
        let serve = agui_handler(AguiHandlerOptions::new(agent, support::start, tasks.spawn()));
        let client = client_run_with(&tasks, &serve, &run_body("r1"), request.signal());
        expect_cancelled(&client.events, reason);
    }

    let mut events = events_of(&failing_run(false));
    let result = RunResult::from_events(&events);
    assert!(!result.usage.estimated);
    let mapping = mapped(&events);
    let run_error = json!({
        "type": "RUN_ERROR",
        "message": "The run failed (provider_error).",
        "code": "provider_error",
        "usage": usage_of(&result),
    });
    assert_eq!(mapping.last(), Some(&run_error));
    events.push(AgentEvent::RunFinished { stop_reason: StopReason::End, output: None });
    assert_eq!(mapped(&events), mapping);
    let client = serve_once(failing_run(false));
    assert_eq!(client.events, mapping);
    assert!(!client.text.contains(SENTINEL));

    let events = events_of(&failing_run(true));
    assert!(RunResult::from_events(&events).usage.estimated);
    let run_error = json!({
        "type": "RUN_ERROR",
        "message": "The run failed (provider_error).",
        "code": "provider_error",
    });
    assert_eq!(mapped(&events).last(), Some(&run_error));
    let client = serve_once(failing_run(true));
    assert_eq!(client.last(), &run_error);
    assert!(!client.text.contains(SENTINEL));
}

const AFTER_SENTINEL: &str = "SENTINEL-after-model-feedback-91c2";

fn tool_run() -> (Agent, Arc<FakeModel>) {
    let calls = [
        ("call-deny", "remove", "{}"),
        ("call-guide", "nudge", "{}"),
        ("call-crash", "crash", "{}"),
    ];
    let script = vec![
        reply(&[], &calls),
        reply(&["Here is a draft."], &[("call-guided", "lookup", "{}")]),
        reply(&["Final."], &[]),
    ];
    let mut hooks = Middleware::default();
    hooks.before_tool = Some(Arc::new(|_, call| {
        let decision = match call.name.as_str() {
            "remove" => Decision::Deny { reason: "DENY-REASON".to_owned() },
            "nudge" => Decision::Guide { feedback: "GUIDE-FEEDBACK".to_owned() },
            _ => Decision::Proceed,
        };
        future::ready(Ok(decision)).boxed()
    }));
    hooks.after_model = Some(Arc::new(|ctx, _| {
        let guide = Decision::Guide { feedback: AFTER_SENTINEL.to_owned() };
        future::ready(Ok(if ctx.step == 2 { guide } else { Decision::Proceed })).boxed()
    }));
    let ok = || json!({ "ok": true });
    let tools = vec![
        tool("remove", ok()),
        tool("nudge", ok()),
        crashing("crash", "CRASH-MESSAGE"),
        lookup(),
    ];
    let mut options = agent_options(tools);
    options.middleware = vec![hooks];
    scripted_with(script, Budget::new(5), options)
}

/// FR-AG3: given a run with a beforeTool deny, a beforeTool guide and a throwing tool, then a
/// streamed reply calling a tool that afterModel guides with a sentinel, then a second reply, when
/// it is mapped and served, then each TOOL_CALL_RESULT content is the JSON text of what the model
/// receives, the guided message ends normally and is followed by lugos.discarded right at the
/// decision, its tool call produces no event, the sentinel is in no frame, and the client completes
#[test]
fn fr_ag3_tool_results_and_discarded_replies() {
    let (agent, model) = tool_run();
    let events = events_of(&agent);
    let mapping = mapped(&events);

    let sent = json!(model.requests()[1].messages);
    let received = sent.as_array().into_iter().flatten().filter(|each| each["role"] == "tool");
    let received =
        received.flat_map(|each| each["content"].as_array().cloned().unwrap_or_default());
    let received: Vec<(Value, Value)> =
        received.map(|part| (part["callId"].clone(), json!(part["output"].to_string()))).collect();
    let results = mapping.iter().filter(|event| event["type"] == "TOOL_CALL_RESULT");
    let results: Vec<(Value, Value)> =
        results.map(|event| (event["toolCallId"].clone(), event["content"].clone())).collect();
    assert_eq!(results, received);
    let ids: Vec<&Value> = results.iter().map(|(id, _)| id).collect();
    assert_eq!(ids, ["call-deny", "call-guide", "call-crash"]);
    for ((_, content), text) in
        results.iter().zip(["DENY-REASON", "GUIDE-FEEDBACK", "CRASH-MESSAGE"])
    {
        assert!(content.to_string().contains(text), "{content}");
    }

    let decision = events.iter().position(
        |event| matches!(event, AgentEvent::Decision { decision: Decision::Guide { feedback }, .. } if feedback == AFTER_SENTINEL),
    );
    let decision = decision.expect("the guide decision");
    let guided = events.iter().find_map(|event| match event {
        AgentEvent::TextDelta { message_id, delta } if delta == "Here is a draft." => {
            Some(message_id.clone())
        }
        _ => None,
    });
    let before = mapped(&events[..decision]);
    assert!(before.contains(&json!({ "type": "TEXT_MESSAGE_END", "messageId": guided })));
    let discarded = json!({
        "type": "CUSTOM",
        "name": "lugos.discarded",
        "value": { "messageId": guided },
    });
    assert_eq!(mapped(&events[..=decision])[before.len()..], [discarded]);
    assert!(mapping.iter().all(|event| event["toolCallId"] != "call-guided"));
    assert!(!json!(mapping).to_string().contains(AFTER_SENTINEL));

    let client = serve_once(tool_run().0);
    assert_eq!(client.events, mapping);
    assert!(!client.text.contains(AFTER_SENTINEL));
    assert_eq!(client.last()["result"], "Final.");
}
