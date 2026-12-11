// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A run the reference interrupted on an A2A `INPUT_REQUIRED`, resumed by Rust (FR-RPP11).
//! `conformance/fixtures/a2a/runs/input-required/` holds a durable run of the reference whose A2A
//! tool asked once, recorded on the hitl desk and answered approved. Rust loads the run record and
//! the approval store into fresh stores, as a second process, and resumes it through
//! `resume_options` with a new connection whose transport replays the recorded answers: its events,
//! final record and requests must equal the reference's. The same record with a carry lugos did
//! not write ends the tool call `tool_failed` and sends nothing but the card request.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{
    AgentOptions, BoxError, Budget, HttpRequest, HttpResponse, HttpTransport, RunOptions,
    RunRecord, RunStore, define_agent,
};
use lugos_hitl::{
    DeskOptions, DurableRuns, MemoryApprovalStore, ResumeReadiness, create_approvals,
    memory_run_store,
};
use lugos_testing::{canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use support::{from_json, respond};

fn case() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/a2a/runs/input-required")
}

fn text(name: &str) -> String {
    std::fs::read_to_string(case().join(name)).expect("a fixture file")
}

fn read(name: &str) -> Value {
    serde_json::from_str(&text(name)).expect("JSON")
}

/// `request` in the fixtures' form: headers by lower-case name, sorted, body canonical.
fn sent(request: &HttpRequest) -> Value {
    let mut headers: Vec<(String, String)> = request
        .headers
        .iter()
        .map(|(name, value)| (name.to_ascii_lowercase(), value.clone()))
        .collect();
    headers.sort();
    let body = if request.body.is_empty() {
        Value::Null
    } else {
        Value::String(canonical(&serde_json::from_slice(&request.body).expect("a JSON body")))
    };
    let headers: Vec<Value> =
        headers.into_iter().map(|(name, value)| json!([name, value])).collect();
    json!({ "method": request.method, "url": request.url, "headers": headers, "body": body })
}

/// An `HttpTransport` answering each request with the next recorded answer.
struct Replay {
    answers: Vec<Value>,
    requests: Mutex<Vec<HttpRequest>>,
}

impl HttpTransport for Replay {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        let Some(answer) = self.answers.get(requests.len()).cloned() else {
            let error: BoxError =
                format!("request {} was not recorded: {}", requests.len() + 1, request.url).into();
            return future::ready(Err(error)).boxed();
        };
        requests.push(request);
        let status =
            u16::try_from(answer["status"].as_u64().unwrap_or_default()).unwrap_or_default();
        let content_type = answer["contentType"].as_str().unwrap_or("application/json");
        future::ready(Ok(respond(
            status,
            answer["body"].as_str().unwrap_or_default(),
            content_type,
        )))
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// What the second process saw: its events as canonical lines, its record, its requests.
struct Resumed {
    lines: Vec<String>,
    record: Option<RunRecord>,
    requests: Vec<Value>,
}

/// Loads `record` and the recorded approvals, then resumes as the reference's second process.
fn second_process(record: Value, outgoing: &Value) -> Resumed {
    let setup = read("setup.json");
    let clock = Arc::new(fixed_clock(setup["clock"]["now"].as_u64().unwrap_or_default(), 0));
    let runs = Arc::new(memory_run_store());
    let loaded: RunRecord = from_json(record);
    block_on(runs.create(loaded.clone())).expect("created");
    let store = MemoryApprovalStore::from_json(from_json(read("approvals.json")));
    let mut options = DeskOptions::new(Arc::new(store), clock);
    let ids = Arc::new(sequential_ids(setup["leases"]["second"].as_str().unwrap_or_default()));
    let lease_ms = setup["leases"]["ms"].as_u64().unwrap_or_default();
    options.runs = Some(DurableRuns { store: runs.clone(), ids, lease_ms });
    let desk = create_approvals(options).expect("a valid desk");
    let ResumeReadiness::Ready { resume, approvals, durable, .. } =
        block_on(desk.resume_options(&loaded.run_id, None)).expect("read")
    else {
        panic!("not ready")
    };

    let connection = &setup["connection"];
    let answers = outgoing
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|e| e["response"].clone())
        .collect();
    let transport = Arc::new(Replay { answers, requests: Mutex::default() });
    let fixed: Vec<(String, String)> = connection["headers"]
        .as_object()
        .map(|headers| {
            headers
                .iter()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_owned()))
                .collect()
        })
        .unwrap_or_default();
    let mut connecting: A2aOptions =
        A2aOptions::new(connection["url"].as_str().unwrap_or_default(), transport.clone());
    connecting.headers = Some(Arc::new(move || fixed.clone()));
    connecting.name = connection["name"].as_str().map(str::to_owned);
    let tool = block_on(connect_a2a(connecting)).expect("connected").tool;

    let mut agent_options = AgentOptions::default();
    agent_options.name = setup["agent"].as_str().unwrap_or_default().to_owned();
    agent_options.tools = vec![tool];
    agent_options.clock = Some(Arc::new(fixed_clock(0, 0)));
    agent_options.ids =
        Some(Arc::new(sequential_ids(setup["ids"]["second"].as_str().unwrap_or_default())));
    let max_steps = setup["budget"]["maxSteps"].as_u64().unwrap_or_default();
    let model = Arc::new(fake_model(from_json(setup["script"].clone())));
    let agent = define_agent(model, Budget::new(max_steps), agent_options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.durable = durable;
    let handle = agent.resume(&resume, approvals, run_options).expect("resumes");
    let events = block_on(handle.collect::<Vec<_>>());
    let lines =
        events.iter().map(|event| canonical(&serde_json::to_value(event).expect("JSON"))).collect();
    let record = block_on(runs.load(&loaded.run_id)).expect("loaded");
    let requests = transport.requests.lock().expect("unpoisoned").iter().map(sent).collect();
    Resumed { lines, record, requests }
}

fn recorded_requests(outgoing: &Value) -> Vec<Value> {
    outgoing
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|exchange| exchange["request"].clone())
        .collect()
}

/// FR-RPP11: given the run the reference interrupted on an A2A INPUT_REQUIRED, its approval records,
/// and the same record with a tampered carry, when Rust resumes each through lugos-hitl's desk, then
/// the events, final record and outgoing requests equal the reference's, and the tampered carry
/// gives tool_failed with nothing run but the card request; resumed against a remote that asks
/// again, the new carry holds the next round, 2, on the same task
#[test]
fn resumes_the_reference_run() {
    let outgoing = read("outgoing.json");
    let resumed = second_process(read("record.json"), &outgoing);
    let expected: Vec<String> = text("expected.jsonl").lines().map(str::to_owned).collect();
    assert_eq!(resumed.lines, expected);
    let record = resumed.record.expect("a record");
    let final_record = format!("{}\n", canonical(&serde_json::to_value(&record).expect("JSON")));
    assert_eq!(final_record, text("final-record.json"));
    assert_eq!(resumed.requests, recorded_requests(&outgoing));

    let tampered = read("tampered.json");
    let refused = second_process(tampered["record"].clone(), &tampered["outgoing"]);
    let expected: Vec<String> = tampered["expected"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(canonical)
        .collect();
    assert_eq!(refused.lines, expected);
    assert!(refused.lines.iter().any(|line| line.contains("tool_failed")), "{:?}", refused.lines);
    let record = refused.record.expect("a record");
    assert_eq!(
        canonical(&serde_json::to_value(&record).expect("JSON")),
        canonical(&tampered["finalRecord"])
    );
    assert_eq!(refused.requests, recorded_requests(&tampered["outgoing"]));

    // The same resume against a remote that asks again on the task: the new carry is the next
    // round of the stored one, as the reference's FR-A2A8 has round 1 then 2 in the carries.
    let stored = &read("record.json")["state"]["approvals"][0]["carry"];
    let mut asking = outgoing.clone();
    let again = json!({ "jsonrpc": "2.0", "id": 1, "result": { "task": {
        "id": stored["taskId"], "contextId": stored["contextId"],
        "status": { "state": "TASK_STATE_INPUT_REQUIRED", "message": {
            "messageId": "agent-message-2", "role": "ROLE_AGENT",
            "parts": [{ "text": "Which day?" }],
        } },
    } } });
    asking[1]["response"]["body"] = Value::String(again.to_string());
    let asked = second_process(read("record.json"), &asking);
    assert_eq!(asked.requests, recorded_requests(&outgoing));
    let state =
        serde_json::to_value(asked.record.expect("a record")).expect("JSON")["state"].clone();
    assert_eq!(
        state["approvals"][0]["carry"],
        json!({ "taskId": stored["taskId"], "contextId": stored["contextId"], "round": 2 })
    );
}
