// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/conformance/client-parse.test.ts
//!
//! FR-ACF2: the ACTS client parse tests (draft), ported offline (ADR 0011, section 11). Each golden
//! payload of the fixture is served, changed only by the adaptations its entry lists, by a
//! hand-written wire fixture after a fixed card, and a run calls the remote agent's tool once:
//! lugos checks its own mapping (a value, an ask or a `tool_failed` error), not only parsing.

mod support;

use lugos_core::{RunResult, StopReason};
use serde_json::{Value, json};
use support::fixture::{applicable, served};
use support::{
    AGENT_URL, CARD_URL, RPC_URL, SEND_MESSAGE, agent_card, call_once, connect_with, value,
    wire_fixture,
};

/// A run over one golden payload.
struct Parsed {
    result: RunResult,
    /// The tool results of the model's second request, when the run made one.
    results: Vec<Value>,
    /// The requests the test transport recorded, as `<method> <url> <JSON-RPC method>`.
    sent: Vec<String>,
    refused: Vec<String>,
}

/// Serves the golden payload of `id` after a fixed card, and runs one call of the tool.
fn parse(id: &str) -> Parsed {
    let handler = wire_fixture(AGENT_URL, agent_card(json!({})), vec![served(&applicable(id))]);
    let (wire, connection) = connect_with(handler, |_| {});
    let (result, results) = call_once(&connection.tool, "What is the weather?");
    let sent = wire
        .requests()
        .into_iter()
        .map(|recorded| {
            let line =
                [recorded.method, recorded.url, recorded.rpc_method.unwrap_or_default()].join(" ");
            line.trim().to_owned()
        })
        .collect();
    Parsed { result, results, sent, refused: wire.refused() }
}

/// FR-ACF2: given the golden payloads of CLIENT-PARSE-001 to -006, each served byte for byte except
/// the adaptations the fixture of FR-ACF1 lists for it, by a hand-written wire fixture after a
/// fixed card, when a run calls the tool once per payload, then 001 (a completed task) and 003 give
/// values holding the artifacts’ text and the task’s ids; 002 (a direct message) a value without
/// taskId; 004 (a JSON-RPC error envelope) a tool_failed error naming the error; 005
/// (INPUT_REQUIRED with a status message) an interrupt whose message is the status text; 006 (text,
/// data, raw and url parts) a value whose text, data and files hold the parts in order, the url
/// part by reference and the raw part as { filename?, mediaType?, bytes } with its byte count and
/// no content
#[test]
fn client_parse() {
    let [one, two, three, four, five, six] =
        ["001", "002", "003", "004", "005", "006"].map(|n| parse(&format!("CLIENT-PARSE-{n}")));

    for parsed in [&one, &two, &three, &four, &five, &six] {
        assert_eq!(
            parsed.sent,
            [format!("GET {CARD_URL}"), format!("POST {RPC_URL} {SEND_MESSAGE}")]
        );
        assert_eq!(parsed.refused, Vec::<String>::new());
    }

    assert_eq!(one.result.stop_reason, Some(StopReason::End));
    assert_eq!(
        one.results,
        value(json!({ "text": "hello world", "taskId": "task-abc-123", "contextId": "ctx-001" }))
    );
    assert_eq!(three.result.stop_reason, Some(StopReason::End));
    assert_eq!(
        three.results,
        value(
            json!({ "text": "result text", "data": [{ "key": "value" }], "taskId": "task-xyz-789", "contextId": "ctx-002" })
        )
    );

    assert_eq!(two.result.stop_reason, Some(StopReason::End));
    assert_eq!(two.results, value(json!({ "text": "I can help with that" })));

    assert_eq!(four.result.stop_reason, Some(StopReason::End));
    assert_eq!(four.results.len(), 1);
    assert_eq!(
        (&four.results[0]["callId"], &four.results[0]["kind"]),
        (&json!("call-1"), &json!("error"))
    );
    assert_eq!(four.results[0]["output"]["code"], "tool_failed");
    let message = four.results[0]["output"]["message"].as_str().unwrap_or_default();
    assert!(message.contains("TaskNotFoundError"), "{message}");

    assert_eq!(five.result.stop_reason, Some(StopReason::Interrupted));
    assert_eq!(five.results, Vec::<Value>::new());
    let approvals =
        five.result.state.as_ref().map(|state| state.approvals.clone()).unwrap_or_default();
    let asked: Vec<Option<String>> = approvals
        .iter()
        .map(|request| request.elicitation.as_ref().map(|e| e.message.clone()))
        .collect();
    assert_eq!(asked, [Some("Please provide more details".to_owned())]);

    assert_eq!(six.result.stop_reason, Some(StopReason::End));
    assert_eq!(
        six.results,
        value(json!({
            "text": "Plain text result",
            "data": [{ "temperature": 72.5, "unit": "fahrenheit" }],
            "files": [
                { "filename": "report.pdf", "mediaType": "application/pdf", "bytes": 8 },
                { "url": "https://example.com/report.pdf", "filename": "report.pdf", "mediaType": "application/pdf" },
            ],
            "taskId": "task-mixed-001",
            "contextId": "ctx-mixed-001",
        }))
    );
    assert!(!json!(six.results).to_string().contains("JVBERi0xLjQ="));
}
