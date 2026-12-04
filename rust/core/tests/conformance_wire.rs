// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The serde forms of lugos-core against the reference's wire fixtures (ADR 0018, sections 3
//! and 7): every case of every wire file of the core's types, read into its type and written back.

use lugos_core::{
    AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalRequest, AssistantPart, JournalEntry,
    Message, ModelStreamPart, RunEnd, RunRecord, SerializableError, SerializedRunState, StopReason,
    ToolCall, ToolPart, ToolResult, Usage,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// The directory of the reference's wire fixtures.
fn wire_dir() -> String {
    format!(
        "{}/../../conformance/fixtures/wire",
        env!("CARGO_MANIFEST_DIR")
    )
}

/// The cases of one wire fixture, by name.
fn cases(file: &str) -> Vec<(String, Value)> {
    let text = std::fs::read_to_string(format!("{}/{file}", wire_dir()))
        .expect("the wire fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("the wire fixture is JSON");
    fixture["cases"]
        .as_array()
        .expect("cases is an array")
        .iter()
        .map(|case| {
            let json = case["json"].as_str().expect("json is a string");
            (
                case["name"].as_str().expect("a case has a name").to_owned(),
                serde_json::from_str(json).expect("a case is JSON"),
            )
        })
        .collect()
}

/// The value of the case named `name` in `file`.
fn case(file: &str, name: &str) -> Value {
    cases(file)
        .into_iter()
        .find(|(found, _)| found == name)
        .map(|(_, value)| value)
        .expect("the case exists")
}

/// Deserializes `value` into `T` and serializes it back.
fn round_trip<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let parsed: T = serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
    serde_json::to_value(parsed).map_err(|error| error.to_string())
}

/// Round trips one case through the type its file and name designate.
fn round_trip_case(file: &str, name: &str, value: &Value) -> Result<Value, String> {
    let kind = value.get("type").and_then(Value::as_str);
    match file {
        "agent-event.json" => round_trip::<AgentEvent>(value),
        "model-stream-part.json" => round_trip::<ModelStreamPart>(value),
        "usage.json" => round_trip::<Usage>(value),
        "tool-call.json" => round_trip::<ToolCall>(value),
        "tool-result.json" => round_trip::<ToolResult>(value),
        "serializable-error.json" => round_trip::<SerializableError>(value),
        "serialized-run-state.json" => round_trip::<SerializedRunState>(value),
        "journal-entry.json" => round_trip::<JournalEntry>(value),
        "message.json" if name.ends_with(" message") => round_trip::<Message>(value),
        "message.json" if kind == Some("tool-result") => round_trip::<ToolPart>(value),
        "message.json" => round_trip::<AssistantPart>(value),
        "approval.json" if name.starts_with("ApprovalRequest") => {
            round_trip::<ApprovalRequest>(value)
        }
        "approval.json" if name.starts_with("ApprovalRecord") => {
            round_trip::<ApprovalRecord>(value)
        }
        "approval.json" => round_trip::<ApprovalAnswer>(value),
        "run-record.json" if name.starts_with("RunEnd") => round_trip::<RunEnd>(value),
        "run-record.json" => round_trip::<RunRecord>(value),
        _ => Err(format!("no type reads {file}")),
    }
}

/// The wire files of lugos-core's types; `cassette.json` holds a type of lugos-testing (T14).
const CORE_FILES: [&str; 11] = [
    "agent-event.json",
    "approval.json",
    "journal-entry.json",
    "message.json",
    "model-stream-part.json",
    "run-record.json",
    "serializable-error.json",
    "serialized-run-state.json",
    "tool-call.json",
    "tool-result.json",
    "usage.json",
];

/// The cases whose fixture wrongly carries a ToolCall's `input` on a ToolResult, which the
/// generator spread into them; the fix of the generator and fixtures is on branch m15/wirefix.
/// TODO(m15/wirefix): empty this list once that fix is merged.
const WIREFIX: [(&str, &str); 4] = [
    ("tool-result.json", "value"),
    ("tool-result.json", "error"),
    ("tool-result.json", "denied"),
    ("message.json", "tool-result part"),
];

/// FR-LANG20: given every case of the wire fixtures of lugos-core's types, when each is
/// deserialized with serde_json into its type and serialized back, then its JSON is unchanged
#[test]
fn every_core_wire_case_round_trips() {
    let mut files: BTreeSet<String> = std::fs::read_dir(wire_dir())
        .expect("the wire folder is readable")
        .map(|entry| {
            entry
                .expect("an entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert!(files.remove("cassette.json"), "lugos-testing reads it");
    assert_eq!(files, CORE_FILES.map(str::to_owned).into());
    let mut count = 0;
    for file in CORE_FILES {
        for (name, value) in cases(file) {
            count += 1;
            if WIREFIX.contains(&(file, name.as_str())) {
                continue;
            }
            assert_eq!(
                round_trip_case(file, &name, &value),
                Ok(value.clone()),
                "{file}: {name}"
            );
        }
    }
    assert_eq!(count, 86);
}

/// Reads the case named `name` of `file` into `T`.
fn read<T: DeserializeOwned>(file: &str, name: &str) -> T {
    serde_json::from_value(case(file, name)).expect("the case reads")
}

/// FR-LANG20: given each field of the absent-or-null list present, null and absent, when each
/// case is deserialized, then a present null is Some(Value::Null) and an absent field None
#[test]
fn present_null_is_some_null_and_absent_is_none() {
    let finished =
        |kind: &str| match read("agent-event.json", &format!("run.finished.output: {kind}")) {
            AgentEvent::RunFinished { output, .. } => output,
            _ => panic!("a run.finished event"),
        };
    let presence = [
        Some(json!("Shipped, arriving Thursday.")),
        Some(Value::Null),
        None,
    ];
    assert_eq!(["present", "null", "absent"].map(finished), presence);

    let carry = |kind: &str| {
        read::<ApprovalRequest>("approval.json", &format!("ApprovalRequest.carry: {kind}")).carry
    };
    assert_eq!(
        ["present", "null", "absent"].map(carry),
        [Some(json!({ "cursor": "a" })), Some(Value::Null), None]
    );

    let record = |field: &str, kind: &str| {
        read::<ApprovalRecord>("approval.json", &format!("ApprovalRecord.{field}: {kind}"))
    };
    assert_eq!(
        ["present", "null", "absent"].map(|kind| record("input", kind).input),
        [Some(json!({ "id": "A-1" })), Some(Value::Null), None]
    );
    assert_eq!(
        ["present", "null", "absent"].map(|kind| record("editedInput", kind).edited_input),
        [Some(json!([1, 2])), Some(Value::Null), None]
    );
    assert_eq!(
        ["present", "null", "absent"].map(|kind| record("content", kind).content),
        [Some(json!("yes")), Some(Value::Null), None]
    );

    let answer = |field: &str, kind: &str| match read(
        "approval.json",
        &format!("ApprovalAnswer.{field}: {kind}"),
    ) {
        ApprovalAnswer::Approved { input, content } => (input, content),
        ApprovalAnswer::Denied { .. } => panic!("an approved answer"),
    };
    assert_eq!(
        ["present", "null", "absent"].map(|kind| answer("input", kind).0),
        [Some(json!({ "id": "A-2" })), Some(Value::Null), None]
    );
    assert_eq!(
        ["present", "null", "absent"].map(|kind| answer("content", kind).1),
        [Some(json!({ "address": "Paris" })), Some(Value::Null), None]
    );

    let end = |kind: &str| match read("run-record.json", &format!("RunEnd.output: {kind}")) {
        RunEnd::Stopped { output, .. } => output,
        RunEnd::Failed { .. } => panic!("a stopped run end"),
    };
    assert_eq!(
        ["present", "null", "absent"].map(end),
        [Some(json!({ "total": 3 })), Some(Value::Null), None]
    );

    let end_output = |kind: &str| {
        read::<SerializedRunState>(
            "serialized-run-state.json",
            &format!("endOutput.value: {kind}"),
        )
        .end_output
        .map(|end| end.value)
    };
    assert_eq!(
        ["present", "null", "absent"].map(end_output),
        [Some(json!("done")), Some(Value::Null), None]
    );
}

/// FR-LANG20: given an event of unknown type, when it is deserialized, then it is an Err
#[test]
fn an_unknown_type_is_an_error() {
    let unknown = json!({ "type": "run.paused", "runId": "id-1" });
    assert!(serde_json::from_value::<AgentEvent>(unknown).is_err());
    assert!(serde_json::from_value::<ModelStreamPart>(json!({ "type": "image" })).is_err());
    assert!(
        serde_json::from_value::<Message>(json!({ "role": "developer", "content": "x" })).is_err()
    );
    let outcome = json!({ "key": "k", "outcome": { "type": "invalid", "issues": [] } });
    assert!(serde_json::from_value::<JournalEntry>(outcome).is_err());
}

/// A value of the wrong shape is an Err (divergence D-2), a missing required JSON value included.
#[test]
fn malformed_values_are_errors() {
    for value in [
        json!("run.started"),
        json!({ "type": "run.started", "runId": 1, "agent": "a" }),
        json!({ "type": "step.started", "step": "1" }),
        json!({ "type": "usage", "usage": { "inputTokens": 1 } }),
        json!({ "type": "run.finished", "stopReason": "later" }),
        json!({ "type": "object.delta", "messageId": "m" }),
        json!({ "type": "tool.result", "result": { "callId": "c", "name": "n", "kind": "value" } }),
        json!({ "type": "decision", "hook": "beforeRun", "decision": { "kind": "proceed" } }),
    ] {
        assert!(
            serde_json::from_value::<AgentEvent>(value.clone()).is_err(),
            "{value}"
        );
    }
    for value in [
        json!({ "type": "finish", "finishReason": { "unified": "done" } }),
        json!({ "type": "tool-call" }),
        json!({ "type": "error" }),
    ] {
        assert!(
            serde_json::from_value::<ModelStreamPart>(value.clone()).is_err(),
            "{value}"
        );
    }
    assert!(serde_json::from_value::<RunEnd>(json!({ "output": 1 })).is_err());
    assert!(
        serde_json::from_value::<ApprovalAnswer>(json!({ "answer": "denied", "action": "accept" }))
            .is_err()
    );
    let returned = json!({ "key": "k", "outcome": { "type": "returned" } });
    assert!(serde_json::from_value::<JournalEntry>(returned).is_err());
}

/// The run's result folds the interrupt's state and the run.error's error, as the reference's
/// resultFromEvents does.
#[test]
fn the_result_folds_state_and_error() {
    let interrupt: AgentEvent = read("agent-event.json", "interrupt");
    let failed: AgentEvent = read("agent-event.json", "run.error");
    let result = lugos_core::RunResult::from_events([&interrupt, &failed]);
    let state: SerializedRunState =
        serde_json::from_value(case("agent-event.json", "interrupt")["state"].clone())
            .expect("the state reads");
    assert_eq!(result.state, Some(state));
    assert_eq!(
        result.error,
        Some(SerializableError {
            name: "Error".to_owned(),
            message: "upstream unavailable".to_owned(),
            code: None,
        })
    );
    assert_eq!(result.stop_reason, None::<StopReason>);
}
