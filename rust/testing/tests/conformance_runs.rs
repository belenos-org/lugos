// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The run fixtures in Rust (ADR 0018, section 5): each record the reference wrote is loaded into
//! the test's own stores, which pass the store contracts, and resumed, recovered or reloaded as a
//! second process would; and the abort case's writing run, whose tool still runs when the run has
//! ended, hands that tool to `RunHandle::residual()`.

mod support;

use futures::FutureExt;
use lugos_testing::{canonical, conversation_store_contract, run_store_contract};
use support::runs::{self, Late};
use support::{Conversations, MapConversationStore, MapRunStore, Plant, failing};

/// FR-LANG23: given each fixtures/runs/<case>/, when Rust loads record.json (and
/// conversation.json) into its test file stores, which pass the ported run-store and
/// conversation-store contracts, and resumes, recovers or reloads it with resume.json, then the
/// events equal expected.jsonl, the record final-record.json and the conversation
/// final-conversation.json canonically, and each write call ran at most once per idempotency key
#[test]
fn each_run_fixture_resumes_in_rust() {
    assert_eq!(failing(&run_store_contract(|| MapRunStore::new(Plant::None))), [""; 0]);
    assert_eq!(
        failing(&conversation_store_contract(|| MapConversationStore::new(Conversations::None))),
        [""; 0]
    );
    let cases = runs::cases();
    assert_eq!(cases.len(), 10, "the ten folders of the six run cases");
    for case in &cases {
        let record = serde_json::from_str(&case.file("record.json")).expect("a run record");
        let conversation = case
            .optional_file("conversation.json")
            .map(|text| serde_json::from_str(&text).expect("a conversation file"));
        let resumed = runs::resume_record(&case.setup, record, conversation);
        let lines: String = resumed.lines.iter().flat_map(|line| [line.as_str(), "\n"]).collect();
        assert_eq!(lines, case.file("expected.jsonl"), "{}: expected.jsonl", case.name);
        let record = serde_json::to_value(&resumed.record).expect("a record has a JSON form");
        assert_eq!(
            format!("{}\n", canonical(&record)),
            case.file("final-record.json"),
            "{}: final-record.json",
            case.name
        );
        assert_eq!(
            resumed.conversation.as_ref().map(|value| format!("{}\n", canonical(value))),
            case.optional_file("final-conversation.json"),
            "{}: final-conversation.json",
            case.name
        );
        for (key, count) in resumed.write_executions() {
            assert!(count <= 1, "{}: the write call {key} ran {count} times", case.name);
        }
    }
}

/// FR-LANG23: given the unknown-outcome and abort-during-write records, when Rust recovers and
/// reloads them, then the unsettled entry gives tool_outcome_unknown and no execution, and the
/// ended record of the abort case executes nothing on reload
#[test]
fn an_unsettled_entry_and_an_ended_record_execute_nothing() {
    let cases = runs::cases();
    for name in ["unknown-outcome", "abort-during-write"] {
        let case = cases.iter().find(|case| case.name == name).expect("the case exists");
        let record = serde_json::from_str(&case.file("record.json")).expect("a run record");
        let resumed = runs::resume_record(&case.setup, record, None);
        let publish = resumed.executions.iter().filter(|run| run.tool == "publish").count();
        assert_eq!(publish, 0, "{name}: publish ran again");
        if name == "unknown-outcome" {
            assert!(resumed.lines.iter().any(|line| line.contains("\"tool_outcome_unknown\"")));
        } else {
            assert!(resumed.lines.is_empty(), "{name}: the reload resumed something");
        }
    }
}

/// FR-LANG23: given the abort-during-write case, when its writing run aborts while the write
/// call executes, then the run ends with aborted at once and its result resolves while the tool
/// is still running; driving RunHandle::residual() completes once the tool has settled, its
/// result discarded
#[test]
fn the_abort_case_hands_the_running_tool_to_residual() {
    let case = runs::case("abort-during-write");
    let written = runs::write_record_with(&case.setup, Late::Released);
    assert_eq!(written.log, ["execute publish", "result", "settled publish"]);
    assert_eq!(written.result["stopReason"], "aborted");
    let record = serde_json::to_value(&written.record).expect("a record has a JSON form");
    assert_eq!(format!("{}\n", canonical(&record)), case.file("record.json"));
    assert_eq!(written.write_executions(), [("w-1:1:0".to_owned(), 1)]);
}

/// FR-LANG23: given the abort-during-write case, when the caller drops RunHandle::residual()
/// instead of driving it, then the tool future is dropped, unsettled, and the record is the same
#[test]
fn dropping_residual_drops_the_running_tool() {
    let case = runs::case("abort-during-write");
    let written = runs::write_record_with(&case.setup, Late::Dropped);
    assert_eq!(written.log, ["execute publish", "result", "dropped publish"]);
    let record = serde_json::to_value(&written.record).expect("a record has a JSON form");
    assert_eq!(format!("{}\n", canonical(&record)), case.file("record.json"));
}

/// FR-LANG23: given the abort-during-write case with a write tool that never settles, when the
/// run aborts, then the run's result resolves anyway and residual() stays pending
#[test]
fn a_tool_that_never_settles_leaves_the_result_resolved() {
    let case = runs::case("abort-during-write");
    let written = runs::write_record_with(&case.setup, Late::Never);
    assert_eq!(written.log, ["execute publish", "result"]);
    assert_eq!(written.result["stopReason"], "aborted");
    let mut residual = written.residual.expect("the residual calls are kept");
    assert!(residual.as_mut().now_or_never().is_none());
}
