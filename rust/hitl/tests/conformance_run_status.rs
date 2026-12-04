// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/hitl/run-status.json` (FR-LANG30): each run record read at its time gives
//! the reference's `RunStatus`, MCP `TaskStatus` and A2A `TaskState`, and each status keeps its
//! JSON form through serde, its output present, `null` or absent.

use lugos_core::RunRecord;
use lugos_hitl::{RunStatus, a2a_task_state, mcp_task_status, run_status};
use lugos_testing::canonical;
use serde_json::{Value, json};

/// The cases of the fixture: name and value.
fn cases() -> Vec<(String, Value)> {
    let path =
        format!("{}/../../conformance/fixtures/hitl/run-status.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("the fixture is JSON");
    let cases = fixture["cases"].as_array().expect("cases is an array");
    cases
        .iter()
        .map(|case| {
            let json = case["json"].as_str().expect("json is a string");
            let name = case["name"].as_str().expect("a case has a name");
            (name.to_owned(), serde_json::from_str(json).expect("a case is JSON"))
        })
        .collect()
}

/// FR-LANG32: given the run records of hitl/run-status.json, each read at its time, when
/// run_status, mcp_task_status and a2a_task_state read them, then each case's status, MCP status
/// and A2A state equal the reference's canonically, the output present, null and absent
#[test]
fn each_run_record_reads_as_the_reference_status() {
    let cases = cases();
    assert_eq!(cases.len(), 12, "the twelve cases of the fixture");
    for (name, case) in cases {
        let record: RunRecord = serde_json::from_value(case["record"].clone()).expect("a record");
        let now = case["now"].as_u64().expect("now is a time");
        let status = run_status(&record, now);
        let actual = json!({
            "record": record,
            "now": now,
            "status": status,
            "mcp": mcp_task_status(&status),
            "a2a": a2a_task_state(&status),
        });
        assert_eq!(canonical(&actual), canonical(&case), "{name}");
    }
}

/// FR-LANG32: given each RunStatus of the fixture, when it is read with serde and written back,
/// then it equals the reference's JSON, a present null output kept as null
#[test]
fn each_run_status_keeps_its_json_form() {
    for (name, case) in cases() {
        let status: RunStatus =
            serde_json::from_value(case["status"].clone()).expect("a run status");
        let written = serde_json::to_value(&status).expect("a run status has a JSON form");
        assert_eq!(canonical(&written), canonical(&case["status"]), "{name}");
    }
}
