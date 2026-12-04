// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/task-status.test.ts
//!
//! Run status and task statuses (ADR 0008, section 7): FR-TS1 to FR-TS3, against the vendored MCP
//! Tasks and A2A 1.0.1 enums quoted with their sources (`support/task_states.rs`).

mod support;

use lugos_core::{RunRecord, SerializedRunState};
use lugos_hitl::{RunStatus, a2a_task_state, mcp_task_status, run_status};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use support::task_states::{
    A2A_TASK_STATE_SOURCE, MCP_TASK_STATUS_SOURCES, a2a_states, mcp_values,
};
use support::{from_json, interrupted_run};

/// Every run status, `finished` with each stop reason but `interrupted`.
fn statuses() -> Vec<RunStatus> {
    from_json(json!([
        { "kind": "running" },
        { "kind": "stranded" },
        { "kind": "interrupted" },
        { "kind": "finished", "stopReason": "end", "output": "Done." },
        { "kind": "finished", "stopReason": "max_steps" },
        { "kind": "finished", "stopReason": "budget" },
        { "kind": "finished", "stopReason": "denied" },
        { "kind": "finished", "stopReason": "aborted" },
        { "kind": "failed", "error": { "name": "LugosError", "message": "The model failed.", "code": "model_failed" } },
    ]))
}

fn label(status: &RunStatus) -> String {
    let json = serde_json::to_value(status).expect("a run status has a JSON form");
    match status {
        RunStatus::Finished { .. } => {
            format!("finished: {}", json["stopReason"].as_str().unwrap_or(""))
        }
        _ => json["kind"].as_str().unwrap_or("").to_owned(),
    }
}

/// The JSON name of a value.
fn name<T: serde::Serialize>(value: T) -> String {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

fn sorted<I: IntoIterator<Item = String>>(values: I) -> Vec<String> {
    values.into_iter().collect::<BTreeSet<_>>().into_iter().collect()
}

/// FR-TS1: given every run status and a fixture of the MCP TaskStatus values as each source writes
/// them, when mcpTaskStatus maps each, then the two sources give the same set, the values are those
/// of ADR 0008 section 7 and in that set, terminal statuses map to completed or cancelled,
/// interrupted to input_required, running and stranded to working, and failed is never produced and
/// listed as deliberately unused
#[test]
fn mcp_task_status_maps_every_run_status() {
    let mcp_unused = ["failed".to_owned()];
    let source = sorted(mcp_values(MCP_TASK_STATUS_SOURCES[0]));
    assert_eq!(source.len(), 5);
    assert_eq!(sorted(mcp_values(MCP_TASK_STATUS_SOURCES[1])), source);
    let mapped: BTreeMap<String, String> =
        statuses().iter().map(|s| (label(s), name(mcp_task_status(s)))).collect();
    let expected: BTreeMap<String, String> = from_json(json!({
        "running": "working", "stranded": "working", "interrupted": "input_required",
        "finished: end": "completed", "finished: max_steps": "completed",
        "finished: budget": "completed", "finished: denied": "completed",
        "finished: aborted": "cancelled", "failed": "completed",
    }));
    assert_eq!(mapped, expected);
    let produced = sorted(mapped.values().cloned());
    for value in &produced {
        assert!(source.contains(value), "{value} is an MCP value");
    }
    assert!(!produced.contains(&"failed".to_owned()));
    assert_eq!(sorted(produced.iter().cloned().chain(mcp_unused.iter().cloned())), source);
}

/// FR-TS2: given the same statuses and a fixture of A2A TaskState names with its source, its
/// terminal set and its interrupted set, when a2aTaskState maps each, then the values are those of
/// ADR 0008 section 7, each is in the fixture, terminal statuses map into the terminal set and
/// interrupted to TASK_STATE_INPUT_REQUIRED, TASK_STATE_REJECTED only for denied, and UNSPECIFIED,
/// SUBMITTED and AUTH_REQUIRED are never produced and listed as deliberately unused
#[test]
fn a2a_task_state_maps_every_run_status() {
    let a2a_unused = ["TASK_STATE_UNSPECIFIED", "TASK_STATE_SUBMITTED", "TASK_STATE_AUTH_REQUIRED"]
        .map(str::to_owned);
    let (names, terminal, interrupted) = a2a_states(A2A_TASK_STATE_SOURCE);
    assert_eq!(names.len(), 9);
    assert_eq!(
        terminal,
        ["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_REJECTED"]
    );
    assert_eq!(interrupted, ["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"]);
    let mapped: BTreeMap<String, String> =
        statuses().iter().map(|s| (label(s), name(a2a_task_state(s)))).collect();
    let expected: BTreeMap<String, String> = from_json(json!({
        "running": "TASK_STATE_WORKING", "stranded": "TASK_STATE_WORKING",
        "interrupted": "TASK_STATE_INPUT_REQUIRED", "finished: end": "TASK_STATE_COMPLETED",
        "finished: max_steps": "TASK_STATE_FAILED", "finished: budget": "TASK_STATE_FAILED",
        "finished: denied": "TASK_STATE_REJECTED", "finished: aborted": "TASK_STATE_CANCELED",
        "failed": "TASK_STATE_FAILED",
    }));
    assert_eq!(mapped, expected);
    for value in mapped.values() {
        assert!(names.contains(value), "{value} is an A2A name");
    }
    for status in statuses() {
        if matches!(status, RunStatus::Finished { .. } | RunStatus::Failed { .. }) {
            assert!(terminal.contains(&name(a2a_task_state(&status))));
        }
    }
    let rejected: Vec<_> =
        mapped.iter().filter(|(_, value)| *value == "TASK_STATE_REJECTED").collect();
    assert_eq!(rejected, [(&"finished: denied".to_owned(), &"TASK_STATE_REJECTED".to_owned())]);
    let produced = sorted(mapped.values().cloned());
    for value in &a2a_unused {
        assert!(!produced.contains(value));
    }
    assert_eq!(sorted(produced.into_iter().chain(a2a_unused)), sorted(names));
}

/// FR-TS3: given run records running with a lease expiring at T read at T − 1 and at T, running
/// without a lease, interrupted, ended with each stop reason and an output, and ended with an error,
/// when runStatus reads each, then running, then stranded at T, stranded, interrupted, finished with
/// the stop reason and output, and failed with the error
#[test]
fn run_status_reads_each_record() {
    let state: SerializedRunState = interrupted_run(&["publish"], "id-").state;
    let record = |fields: Value| -> RunRecord {
        let mut base =
            json!({ "runId": state.run_id, "state": state, "version": 1, "journal": [] });
        for (key, value) in fields.as_object().into_iter().flatten() {
            base[key] = value.clone();
        }
        from_json(base)
    };
    let t = 10_000;
    let leased =
        record(json!({ "status": "running", "lease": { "owner": "id-9", "expiresAt": t } }));
    let kind = |kind: &str| from_json::<RunStatus>(json!({ "kind": kind }));
    assert_eq!(run_status(&leased, t - 1), kind("running"));
    assert_eq!(run_status(&leased, t), kind("stranded"));
    assert_eq!(run_status(&record(json!({ "status": "running" })), t), kind("stranded"));
    assert_eq!(run_status(&record(json!({ "status": "interrupted" })), t), kind("interrupted"));
    for stop_reason in ["end", "max_steps", "budget", "denied", "aborted"] {
        let end = json!({ "stopReason": stop_reason, "output": { "answer": stop_reason } });
        assert_eq!(
            run_status(&record(json!({ "status": "ended", "end": end })), t),
            from_json(
                json!({ "kind": "finished", "stopReason": stop_reason, "output": { "answer": stop_reason } })
            ),
        );
    }
    let error =
        json!({ "name": "LugosError", "message": "The model failed.", "code": "model_failed" });
    assert_eq!(
        run_status(&record(json!({ "status": "ended", "end": { "error": error } })), t),
        from_json(json!({ "kind": "failed", "error": error })),
    );
}
