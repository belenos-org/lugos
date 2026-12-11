// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP11: a run the reference interrupted on `input_required`, resumed by Rust.
//!
//! `conformance/fixtures/mcp/runs/input-required` holds a durable run the reference ran on the
//! lugos-hitl desk until the server asked, recorded and approved (`record.json`, `approvals.json`),
//! then what the reference's second process did with it: the exchanges with the server
//! (`outgoing.json`), the events (`expected.jsonl`) and the final record. Rust's second process
//! loads the record into a fresh run store and the approvals into a fresh approval store, resumes
//! through `resume_options` and replays the server's answers; `tampered.json` is the same record
//! with a carry lugos did not write.

mod support;

use futures::executor::block_on;
use lugos_core::{RunOptions, RunRecord, RunStore};
use lugos_hitl::{
    DeskOptions, DurableRuns, MemoryApprovalStore, ResumeReadiness, create_approvals,
    memory_run_store,
};
use lugos_mcp::{McpOptions, connect_mcp};
use lugos_testing::{canonical, deny_network, fixed_clock, sequential_ids};
use serde_json::Value;
use std::sync::Arc;
use support::{Replay, events, fixture, requests_of, scripted_agent, turns_of};

const CASE: &str = "runs/input-required";

/// What Rust's second process saw: its events, the final record and the requests sent.
struct Resumed {
    events: Vec<String>,
    last: Value,
    sent: Vec<Value>,
}

/// Resumes `record` as the reference's second process did, replaying `exchanges`.
fn resume(record: Value, exchanges: &Value) -> Resumed {
    let setup = fixture(&format!("{CASE}/setup.json"));
    let now = setup["clock"]["now"].as_u64().expect("a time");
    let record: RunRecord = serde_json::from_value(record).expect("a run record");
    let run_id = record.run_id.clone();
    let runs = Arc::new(memory_run_store());
    block_on(runs.create(record)).expect("created");
    let approvals =
        serde_json::from_value(fixture(&format!("{CASE}/approvals.json"))).expect("a store");
    let leases = &setup["leases"];
    let mut options = DeskOptions::new(
        Arc::new(MemoryApprovalStore::from_json(approvals)),
        Arc::new(fixed_clock(now, 0)),
    );
    options.runs = Some(DurableRuns {
        store: runs.clone(),
        ids: Arc::new(sequential_ids(leases["second"].as_str().expect("a prefix"))),
        lease_ms: leases["ms"].as_u64().expect("a lease"),
    });
    let desk = create_approvals(options).expect("a desk");
    let ready = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals, durable, .. } = ready else { panic!("ready") };
    let replay = Replay::new(exchanges);
    let connection = &setup["connection"];
    let mut mcp = McpOptions::new(connection["url"].as_str().expect("a URL"), replay.clone());
    mcp.ids = Arc::new(sequential_ids(connection["ids"].as_str().expect("a prefix")));
    let mcp = block_on(connect_mcp(mcp)).expect("connected");
    let (agent, _) = scripted_agent(
        &mcp.tools,
        turns_of(&setup["script"]),
        setup["ids"]["second"].as_str().expect("a prefix"),
        setup["agent"].as_str().expect("a name"),
        setup["budget"]["maxSteps"].as_u64().expect("a budget"),
    );
    let mut run = RunOptions::default();
    run.durable = durable;
    let events = events(agent.resume(&resume, approvals, run).expect("a resume"));
    mcp.close();
    let last = block_on(runs.load(&run_id)).expect("loaded").expect("a record");
    Resumed {
        events: events
            .iter()
            .map(|event| canonical(&serde_json::to_value(event).expect("JSON")))
            .collect(),
        last: serde_json::to_value(&last).expect("JSON"),
        sent: replay.sent(),
    }
}

/// FR-RPP11: given conformance/fixtures/mcp/runs/input-required, a durable run the reference
/// interrupted on an MCP input_required and recorded on the desk, then the same record with a
/// tampered carry, when Rust resumes each through resume_options and replays the server's answers,
/// then the events, final record and outgoing requests equal the reference's (requestState
/// byte-equal, carry canonical-equal) and the tampered carry gives tool_failed
#[test]
fn fr_rpp11_the_reference_run_resumed() {
    let record = fixture(&format!("{CASE}/record.json"));
    let outgoing = fixture(&format!("{CASE}/outgoing.json"));
    let denial = deny_network();
    let resumed = resume(record.clone(), &outgoing);
    assert_eq!(resumed.sent, requests_of(&outgoing));
    let path = format!(
        "{}/../../conformance/fixtures/mcp/{CASE}/expected.jsonl",
        env!("CARGO_MANIFEST_DIR")
    );
    let expected: Vec<String> = std::fs::read_to_string(path)
        .expect("the events")
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| canonical(&serde_json::from_str(line).expect("JSON")))
        .collect();
    assert_eq!(resumed.events, expected);
    assert_eq!(canonical(&resumed.last), canonical(&fixture(&format!("{CASE}/final-record.json"))));
    assert!(denial.attempts().is_empty());
    // The retry sends the server's requestState back byte for byte.
    let retry: Value = serde_json::from_str(
        outgoing[outgoing.as_array().expect("exchanges").len() - 1]["request"]["body"]
            .as_str()
            .expect("a body"),
    )
    .expect("JSON");
    assert_eq!(
        retry["params"]["requestState"],
        record["state"]["approvals"][0]["carry"]["requestState"]
    );

    let tampered = fixture(&format!("{CASE}/tampered.json"));
    let refused = resume(tampered["record"].clone(), &tampered["outgoing"]);
    assert_eq!(refused.sent, requests_of(&tampered["outgoing"]));
    let expected: Vec<String> =
        tampered["expected"].as_array().expect("events").iter().map(canonical).collect();
    assert_eq!(refused.events, expected);
    assert_eq!(canonical(&refused.last), canonical(&tampered["finalRecord"]));
    assert!(refused.events[1].contains("\"code\":\"tool_failed\""));
}
