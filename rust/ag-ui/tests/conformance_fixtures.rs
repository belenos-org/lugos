// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG9: the shared AG-UI fixtures (ADR 0024, section 7) replayed through Rust.
//! `conformance/fixtures/ag-ui/events.json` holds every run of the event fixtures with the frames
//! the reference maps it to, `handler.json` the reference's answers over scripted agents, and
//! `conformance/ag-ui/null-omission.json` the official fixture of fields a producer leaves out.
//! Frames are compared as canonical JSON: `serde_json` sorts the keys (divergence D-9).

mod support;

use futures::FutureExt;
use futures::future;
use futures::stream::{self, StreamExt};
use lugos_ag_ui::{
    AguiActivity, AguiEvent, AguiHandlerOptions, AguiPending, AguiPendingRequest, AguiResume,
    AguiStart, AguiStarted, RecordedInterrupts, agui_events, agui_handler,
};
use lugos_core::{AgentEvent, Budget, HttpRequest, HttpResponse, ModelStreamPart, ToolResultKind};
use lugos_testing::canonical;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{
    Tasks, agent_options, header, parse_frames, publish, read_json, read_text, scripted_with, tool,
    verify,
};

fn text(value: &Value) -> String {
    value.as_str().expect("a string").to_owned()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn read<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).expect("the form the reference writes")
}

/// The events of recorded SSE text, each as canonical JSON.
fn frames_of(text: &str) -> Vec<String> {
    parse_frames(text).iter().map(canonical).collect()
}

/// Maps the recorded run `case`, checks each event against the schema and their sequence, and
/// gives them as canonical JSON, with the reference's.
fn mapped(fixture: &Value, case: &Value) -> (Vec<String>, Vec<String>) {
    let events: Vec<AgentEvent> = list(&case["events"]).iter().map(read).collect();
    let mut recorded = RecordedInterrupts::new();
    for (id, interrupt) in case["interrupts"].as_object().into_iter().flatten() {
        recorded.insert(id.clone(), text(&interrupt["expiresAt"]));
    }
    let (thread_id, run_id) = (text(&fixture["threadId"]), text(&fixture["runId"]));
    let found = agui_events(&events, &thread_id, &run_id, &recorded);
    let found: Vec<Value> =
        found.iter().map(|event| serde_json::to_value(event).expect("JSON")).collect();
    for event in &found {
        assert!(support::schema::is_event(event), "not an AG-UI 1.0 event: {event}");
    }
    let expected = list(&case["frames"]).iter().flat_map(|frame| frames_of(&text(frame)));
    (found.iter().map(canonical).collect(), expected.collect())
}

/// FR-PLG9: given one recorded run of the event fixtures, when agui_events maps it for the
/// client's ids, then the events equal the reference's frames as canonical JSON, in order, and
/// each one passes the vendored schema
#[test]
fn one_recorded_run_maps_to_the_reference_s_frames() {
    let fixture = read_json("fixtures/ag-ui/events.json");
    let (found, expected) = mapped(&fixture, &fixture["cases"][0]);
    assert_eq!(found, expected);
}

/// FR-PLG9: given every run of the event fixtures and its recorded interrupts, when agui_events
/// maps it for the client's ids, then the events equal the reference's frames as canonical JSON,
/// in order, and each one passes the vendored schema
#[test]
fn every_recorded_run_maps_to_the_reference_s_frames() {
    let fixture = read_json("fixtures/ag-ui/events.json");
    let cases = list(&fixture["cases"]);
    assert_eq!(cases.len(), 46);
    for case in cases {
        let (found, expected) = mapped(&fixture, case);
        assert_eq!(found, expected, "{}#{}", case["source"], case["run"]);
    }
}

/// FR-PLG9: given the official null-omission cases of the events lugos emits, when each is read
/// and written again, then the JSON equals the expected form: no absent field is written null, and
/// nulls inside a value stay
#[test]
fn no_absent_field_is_written_null() {
    let fixture = read_json("ag-ui/null-omission.json");
    let mut applied = Vec::new();
    for case in list(&fixture["stream"]) {
        let Ok(event) = serde_json::from_value::<AguiEvent>(case["input"].clone()) else {
            continue;
        };
        let written = serde_json::to_value(&event).expect("JSON");
        if written == case["expected"] {
            applied.push(text(&case["name"]));
        }
    }
    let expected = [
        "run_started_without_parent_run_id_or_input",
        "step_started",
        "text_message_start_without_name",
        "text_message_content",
        "text_message_end",
        "tool_call_start_without_parent_message_id",
        "tool_call_args",
        "tool_call_end",
        "tool_call_result_without_role",
        "activity_snapshot_with_replace_set",
        "custom_event_with_nulls_inside_the_value",
        "run_error_without_code",
        "run_finished_without_result_or_outcome",
        "run_finished_with_success_outcome",
        "run_finished_with_sparse_interrupt_and_a_null_metadata_value",
        "run_finished_with_explicit_optional_nulls",
    ];
    assert_eq!(applied, expected);
}

/// A scripted turn. The file leaves out the message of the `LugosError` an `error` part failed
/// with, which no frame carries.
fn turn(parts: &Value) -> Vec<ModelStreamPart> {
    let mut parts = parts.clone();
    for part in parts.as_array_mut().into_iter().flatten().filter(|part| part["type"] == "error") {
        part["error"]["message"] = json!("upstream down");
    }
    read(&parts)
}

/// The handler an exchange's `setup` describes: the scripted turns, the tools, the `expiresAt` its
/// `interrupts` hook records, what its `resume` hook gives, and how `start` refuses.
fn options_of(setup: &Value, tasks: &Tasks) -> AguiHandlerOptions {
    let tools = list(&setup["tools"]).iter().map(|name| match name.as_str() {
        Some("publish") => publish(),
        _ => tool("chart", json!({ "bars": [1, 2] })),
    });
    let script = list(&setup["script"]).iter().map(turn).collect();
    let (agent, _) = scripted_with(script, Budget::new(5), agent_options(tools.collect()));
    let refused = setup["start"].clone();
    let start = move |_| {
        let started = match &refused {
            Value::Null => Ok(AguiStart::new("Hello", ()).into()),
            Value::Number(status) => {
                let status = status.as_u64().and_then(|status| status.try_into().ok());
                let body = stream::iter([Ok(b"Who are you?".to_vec())]).boxed();
                let status = status.expect("a status");
                Ok(AguiStarted::Respond(HttpResponse { status, headers: Vec::new(), body }))
            }
            _ => Err("the policy service is down".into()),
        };
        future::ready(started).boxed()
    };
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    if let Some(expires_at) = setup["expiresAt"].as_str().map(str::to_owned) {
        options.interrupts = Some(Arc::new(move |events, _| {
            let ids = events.iter().filter_map(|event| match event {
                AgentEvent::Interrupt { request, .. } => Some(request.request_id.clone()),
                _ => None,
            });
            future::ready(Ok(ids.map(|id| (id, expires_at.clone())).collect())).boxed()
        }));
    }
    if setup["pending"].is_array() || setup["resume"].is_object() {
        let setup = setup.clone();
        options.resume = Some(Arc::new(move |_| {
            let resumed = if setup["resume"].is_object() {
                let (state, answers) = (&setup["resume"]["resume"], &setup["resume"]["approvals"]);
                AguiResume::new(read(state), read(answers), ()).into()
            } else {
                let pending = list(&setup["pending"]).iter().map(|each| AguiPendingRequest {
                    request: read(&each["request"]),
                    expires_at: Some(text(&each["expiresAt"])),
                });
                let run_id = Some(text(&setup["lugosRunId"]));
                AguiPending { pending: pending.collect(), run_id }.into()
            };
            future::ready(Ok(resumed)).boxed()
        }));
    }
    if list(&setup["tools"]).contains(&json!("chart")) {
        options.activities = Some(Arc::new(|event| match event {
            AgentEvent::ToolResult { result, .. } if result.kind == ToolResultKind::Value => {
                Some(AguiActivity {
                    message_id: format!("chart-{}", result.call_id),
                    activity_type: "chart".to_owned(),
                    content: Map::from_iter([("result".to_owned(), result.output.clone())]),
                    replace: Some(true),
                })
            }
            _ => None,
        }));
    }
    options
}

/// FR-PLG9: given the reference's handler exchanges (a new run, a run error, an interrupt, one not
/// recorded, a pending answer, a resumed run, an activity, and the refusals before the run), when
/// Rust's handler serves each request, then status, content type and body equal the reference's,
/// each frame as canonical JSON, and each stream passes the vendored schema
#[test]
fn every_recorded_exchange_gets_the_reference_s_answer() {
    let fixture = read_json("fixtures/ag-ui/handler.json");
    let exchanges = list(&fixture["exchanges"]);
    assert_eq!(exchanges.len(), 11);
    for exchange in exchanges {
        let (tasks, name) = (Tasks::default(), &exchange["name"]);
        let serve = agui_handler(options_of(&exchange["setup"], &tasks));
        let (sent, expected) = (&exchange["request"], &exchange["response"]);
        let request = HttpRequest {
            method: text(&sent["method"]),
            url: format!("http://lugos.test{}", text(&sent["path"])),
            headers: read(&sent["headers"]),
            body: text(&sent["body"]).into_bytes(),
        };
        let response = tasks.block_on(serve(request, Default::default()));
        assert_eq!(json!(response.status), expected["status"], "{name}");
        let content_type = header(&response, "content-type").map(str::to_owned);
        assert_eq!(json!(content_type), expected["contentType"], "{name}");
        let (found, recorded) = (tasks.block_on(read_text(response.body)), text(&expected["body"]));
        if content_type.as_deref() == Some("text/event-stream") {
            assert_eq!(frames_of(&found), frames_of(&recorded), "{name}");
            verify(&parse_frames(&found));
        } else {
            assert_eq!(found, recorded, "{name}");
        }
    }
}

/// FR-PLG9: given events that break the schema (an unknown field, a missing one, a wrong type),
/// when the validator the tests use reads them, then it refuses each one
#[test]
fn the_validator_refuses_what_the_schema_forbids() {
    let valid = json!({ "type": "STEP_STARTED", "stepName": "step-1" });
    assert!(support::schema::is_event(&valid));
    for broken in [
        json!({ "type": "STEP_STARTED" }),
        json!({ "type": "STEP_STARTED", "stepName": 1 }),
        json!({ "type": "STEP_BEGAN", "stepName": "step-1" }),
        json!({ "type": "TEXT_MESSAGE_CONTENT", "messageId": "m1" }),
        json!({ "type": "RUN_FINISHED", "threadId": "t1", "runId": "r1", "outcome": { "type": "?" } }),
    ] {
        assert!(!support::schema::is_event(&broken), "{broken}");
    }
}
