// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/conformance/request-state.test.ts
//!
//! FR-CF3: the `sep-2322-client-request-state` client scenario, ported in process. The server is
//! the scenario's mock and records each check as the mock does; the answer without `resultType` is
//! a hand-written wire answer.

mod scenario_runs;
mod support;

use futures::executor::block_on;
use lugos_core::{HttpResponse, ModelRequest, ModelStreamPart, RunOptions, StopReason};
use lugos_mcp::{McpOptions, connect_mcp};
use scenario_runs::{MCP_URL, listed_tools};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use support::checks::{Verdict, failed_checks};
use support::{
    McpServer, Recorded, Retry, call_turn, form, input_required, json_response, resume_approved,
    scenario, scripted_agent, text_result, text_turn, tool_results_in,
};

/// Each asserted check of the fixture, by name, and the id the mock records it under.
const CHECK_IDS: [(&str, &str); 5] = [
    ("MRTRClientRequestStateEchoed", "sep-2322-client-request-state-echoed"),
    ("MRTRClientJsonRpcIdDifferent", "sep-2322-client-jsonrpc-id-different"),
    ("MRTRClientNoStateOmitted", "sep-2322-client-no-state-omitted"),
    ("MRTRClientParallelIsolation", "sep-2322-client-parallel-isolation"),
    ("DefaultResultTypeComplete", "sep-2322-default-result-type-complete"),
];

/// The scenario's mock: what it sent, and the checks it records, each a list of errors.
#[derive(Default)]
struct Mock {
    outcomes: BTreeMap<&'static str, Vec<String>>,
    original: Value,
    sent: Option<String>,
}

fn confirm_form() -> Value {
    json!({ "type": "object", "properties": { "confirmed": { "type": "boolean", "description": "Confirm?" } } })
}

impl Mock {
    /// Answers one tools/call, recording the checks the mock records.
    fn call(&mut self, name: &str, retry: &Retry) -> Value {
        if name == "test_mrtr_echo_state" {
            if retry.input_responses.is_none() {
                self.original = retry.id.clone();
                let sent = json!({ "nonce": "nonce-1", "originalId": retry.id }).to_string();
                self.sent = Some(sent.clone());
                let ask = json!({ "confirm": form("Please confirm to continue", confirm_form()) });
                return input_required(Some(ask), Some(&sent));
            }
            let errors = match retry.request_state.as_ref().and_then(Value::as_str) {
                None => vec!["Client did not include requestState in retry".to_owned()],
                Some(state) if Some(state) != self.sent.as_deref() => {
                    vec!["requestState was not echoed back exactly".to_owned()]
                }
                Some(_) => vec![],
            };
            self.outcomes.insert("sep-2322-client-request-state-echoed", errors);
            let same = retry.id == self.original;
            let errors = if same {
                vec![format!("JSON-RPC id is the same on retry ({})", retry.id)]
            } else {
                vec![]
            };
            self.outcomes.insert("sep-2322-client-jsonrpc-id-different", errors);
            return text_result("echo-state-ok");
        }
        if name == "test_mrtr_no_state" {
            if retry.input_responses.is_none() {
                let ask = form("Please confirm to continue (no state test)", confirm_form());
                return input_required(Some(json!({ "confirm": ask })), None);
            }
            let errors = match &retry.request_state {
                None => vec![],
                Some(state) => vec![format!("Client included requestState ({state})")],
            };
            self.outcomes.insert("sep-2322-client-no-state-omitted", errors);
            return text_result("no-state-ok");
        }
        let mut isolation = Vec::new();
        if retry.input_responses.is_some() {
            isolation.push("Unrelated tool call included inputResponses".to_owned());
        }
        if retry.request_state.is_some() {
            isolation.push("Unrelated tool call included requestState".to_owned());
        }
        self.outcomes.insert("sep-2322-client-parallel-isolation", isolation);
        text_result("unrelated-ok")
    }

    /// The answer without `resultType`, which a 2026-07-28 server never sends.
    fn wire(&mut self, recorded: &Recorded) -> Option<HttpResponse> {
        let params = recorded.params();
        if recorded.method() != Some("tools/call") || params["name"] != "test_mrtr_no_result_type" {
            return None;
        }
        let retried = params.contains_key("inputResponses");
        let errors =
            if retried { vec!["Client retried with inputResponses".to_owned()] } else { vec![] };
        self.outcomes.insert("sep-2322-default-result-type-complete", errors);
        let text = if retried { "unexpected-retry" } else { "no-result-type-test-ok" };
        let mut result = json!({ "content": [{ "type": "text", "text": text }] });
        if retried {
            result["resultType"] = json!("complete");
        }
        Some(json_response(
            &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "result": result }),
            200,
        ))
    }

    /// A check's outcome; one never recorded fails.
    fn verdict(&self, id: &str) -> Verdict {
        match self.outcomes.get(id) {
            None => Err("Tool was not called by client or MRTR flow not completed".to_owned()),
            Some(errors) if errors.is_empty() => Ok(()),
            Some(errors) => Err(errors.join("; ")),
        }
    }
}

fn text(value: &str) -> Value {
    json!([{ "type": "text", "text": value }])
}

/// The outputs of the tool results the model received in `request`.
fn outputs_of(request: Option<&ModelRequest>) -> Vec<Value> {
    tool_results_in(request).iter().map(|result| result["output"].clone()).collect()
}

/// A script that calls `names` with no arguments, then ends.
fn calling(names: &[&str]) -> Vec<Vec<ModelStreamPart>> {
    let calls: Vec<(&str, Value)> = names.iter().map(|name| (*name, json!({}))).collect();
    vec![call_turn(&calls), text_turn("Done.")]
}

/// FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when runs
/// are resumed approved, two of them in parallel, then every check of the scenario holds: the
/// exact requestState echo, a new id, no requestState when absent, the parallel retries isolated,
/// an answer without resultType never retried; that answer ends the call tool_failed
#[test]
fn the_request_state_scenario() {
    let fixture = scenario("sep-2322-client-request-state");
    let mock = Arc::new(Mutex::new(Mock::default()));
    let (calls, wires) = (mock.clone(), mock.clone());
    let server = Arc::new(
        McpServer::new("mrtr-mock-server", listed_tools(&fixture))
            .answering(move |name: &str, _: &Map<String, Value>, retry: &Retry| {
                Some(Ok(calls.lock().expect("unpoisoned").call(name, retry)))
            })
            .with_wire(move |recorded: &Recorded, _| {
                wires.lock().expect("unpoisoned").wire(recorded)
            }),
    );
    let connection =
        block_on(connect_mcp(McpOptions::new(MCP_URL, server.clone()))).expect("connected");
    let tools = connection.tools.clone();
    let (echo, echo_model) =
        scripted_agent(&tools, calling(&["test_mrtr_echo_state"]), "mr-", "assistant", 4);
    let (no_state, no_state_model) =
        scripted_agent(&tools, calling(&["test_mrtr_no_state"]), "mr-", "assistant", 4);
    let (other, other_model) = scripted_agent(
        &tools,
        calling(&["test_mrtr_unrelated", "test_mrtr_no_result_type"]),
        "mr-",
        "assistant",
        4,
    );
    let echo_asked =
        block_on(echo.run("Echo the state.", RunOptions::default()).expect("a run").result());
    let no_state_asked =
        block_on(no_state.run("Use no state.", RunOptions::default()).expect("a run").result());
    assert_eq!(
        [echo_asked.stop_reason, no_state_asked.stop_reason],
        [Some(StopReason::Interrupted), Some(StopReason::Interrupted)]
    );

    let content = json!({ "confirmed": true });
    let (echoed, stateless, unrelated) = block_on(futures::future::join3(
        resume_approved(&echo, echo_asked.state.as_ref().expect("a state"), content.clone())
            .result(),
        resume_approved(&no_state, no_state_asked.state.as_ref().expect("a state"), content)
            .result(),
        other.run("Call the other tools.", RunOptions::default()).expect("a run").result(),
    ));
    connection.close();

    let end = Some(StopReason::End);
    assert_eq!([echoed.stop_reason, stateless.stop_reason, unrelated.stop_reason], [end, end, end]);
    assert_eq!(outputs_of(echo_model.requests().get(1)), [text("echo-state-ok")]);
    assert_eq!(outputs_of(no_state_model.requests().get(1)), [text("no-state-ok")]);
    // The 2026-07-28 schema requires resultType of servers on that version: the answer without it
    // is sent once and ends the call tool_failed.
    let outputs = outputs_of(other_model.requests().get(1));
    assert_eq!(outputs.len(), 2);
    assert_eq!(outputs[0], text("unrelated-ok"));
    assert_eq!(outputs[1]["code"], "tool_failed");
    let sent = server
        .calls("tools/call")
        .into_iter()
        .filter(|recorded| recorded.params()["name"] == "test_mrtr_no_result_type")
        .count();
    assert_eq!(sent, 1);
    let mock = mock.lock().expect("unpoisoned");
    let verdicts: BTreeMap<String, Verdict> =
        CHECK_IDS.iter().map(|(name, id)| ((*name).to_owned(), mock.verdict(id))).collect();
    assert_eq!(failed_checks(&fixture["checks"], &verdicts), Vec::<String>::new());
}
