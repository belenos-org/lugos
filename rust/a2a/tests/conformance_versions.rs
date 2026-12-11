// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/conformance/versions.test.ts
//!
//! FR-ACF3: the TCK client requirements and ACTS CLIENT-CAP-001, against the in-process server.
//! VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 (ADR 0011, section 11): the version header, a
//! patch version that must not affect negotiation, the selected interface's tenant, and no JSON-RPC
//! method but `SendMessage`, over runs that complete, ask and resume, abort and fail.

mod support;

use futures::executor::block_on;
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{AbortController, RunOptions, RunResult, StopReason, Tool};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    AGENT_URL, CARD_URL, Done, RPC_URL, SEND_MESSAGE, TckExecutor, TestTransport, a2a_server,
    agent_card, call_turn, json_rpc_interface, run, scripted_agent, text_turn, until_done,
};

/// A card whose only usable interface is `RPC_URL` at `version`, after an HTTP+JSON interface and
/// a JSON-RPC 0.3 one that lugos must not select; `extra` adds fields to the usable interface.
fn card(version: &str, extra: Value) -> Value {
    agent_card(json!({
        "supportedInterfaces": [
            { "url": format!("{AGENT_URL}/rest"), "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" },
            json_rpc_interface(&format!("{AGENT_URL}/v03"), "0.3", json!({})),
            json_rpc_interface(RPC_URL, version, extra),
        ],
    }))
}

/// The four flows over one server.
struct Flows {
    wire: Arc<TestTransport>,
    completed: RunResult,
    resumed: Done,
    aborted: RunResult,
    failed: RunResult,
}

fn script(message: &str) -> Vec<Vec<lugos_core::ModelStreamPart>> {
    vec![call_turn("weather", json!(message)), text_turn("Done.")]
}

/// Connects to a server serving `served`, its handler built on `handler`; runs four flows.
fn flows(served: Value, handler: Value) -> Flows {
    let test = TckExecutor::new();
    let wire = TestTransport::new(a2a_server(served, test.clone(), Some(handler), AGENT_URL));
    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    let tool: Arc<dyn Tool> = block_on(connect_a2a(options)).expect("connected").tool;
    let run_once = |message: &str| {
        run(&scripted_agent(vec![tool.clone()], script(message)).agent, "Ask the remote agent.")
    };

    let completed = run_once("tck-complete-task weather");
    let asking = scripted_agent(vec![tool.clone()], script("tck-input-required weather"));
    let resumed = until_done(&asking.agent, "Ask the remote agent.", &["Paris"]);

    let controller = AbortController::new();
    let stop = controller.clone();
    test.on_wait(move || stop.abort());
    let mut aborting = RunOptions::default();
    aborting.signal = Some(controller.signal());
    let waiting = scripted_agent(vec![tool.clone()], script("tck-wait"));
    let aborted =
        block_on(waiting.agent.run("Ask the remote agent.", aborting).expect("starts").result());

    let failed = run_once("tck-fail-task weather");
    Flows { wire, completed, resumed, aborted, failed }
}

/// FR-ACF3: given VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001 and CLIENT-CAP-001 on the server,
/// a served card whose interface declares protocolVersion 1.0.1 and tenant t1, the SDK handler
/// built on the same card declaring 1.0 (the adaptation of FR-ACF1), and a card with no tenant,
/// when connectA2a and runs that complete a task, ask and are resumed until completion, are aborted
/// in flight, and end on a failed task, then every recorded request, the card request and the
/// resumed round included, carries A2A-Version exactly 1.0; the 1.0.1 interface is selected; with
/// t1, every JSON-RPC request’s params.tenant is t1, and without, none holds tenant; every JSON-RPC
/// method these runs sent is SendMessage
#[test]
fn versions() {
    let with_tenant =
        flows(card("1.0.1", json!({ "tenant": "t1" })), card("1.0", json!({ "tenant": "t1" })));
    let without_tenant = flows(card("1.0", json!({})), card("1.0", json!({})));

    for flow in [&with_tenant, &without_tenant] {
        assert_eq!(flow.completed.stop_reason, Some(StopReason::End));
        assert_eq!(flow.resumed.asked, ["Which city?"]);
        assert_eq!(flow.resumed.result.stop_reason, Some(StopReason::End));
        assert_eq!(flow.aborted.stop_reason, Some(StopReason::Aborted));
        assert_eq!(flow.failed.stop_reason, Some(StopReason::End));

        // One card request, then complete, ask, resumed round, abort, fail: to the interface.
        let requests = flow.wire.requests();
        let lines: Vec<String> =
            requests.iter().map(|r| format!("{} {}", r.method, r.url)).collect();
        let mut expected = vec![format!("GET {CARD_URL}")];
        expected.extend(std::iter::repeat_n(format!("POST {RPC_URL}"), 5));
        assert_eq!(lines, expected);
        let versions: Vec<Option<String>> =
            requests.iter().map(|r| r.header("A2A-Version")).collect();
        assert_eq!(versions, vec![Some("1.0".to_owned()); 6]);
        let methods: Vec<Option<String>> =
            flow.wire.posts().into_iter().map(|r| r.rpc_method).collect();
        assert_eq!(methods, vec![Some(SEND_MESSAGE.to_owned()); 5]);
        assert_eq!(flow.wire.refused(), Vec::<String>::new());
    }

    let tenants = |flow: &Flows| -> Vec<Value> {
        flow.wire
            .posts()
            .iter()
            .map(|r| r.params.get("tenant").cloned().unwrap_or(json!("(none)")))
            .collect()
    };
    assert_eq!(tenants(&with_tenant), vec![json!("t1"); 5]);
    assert_eq!(tenants(&without_tenant), vec![json!("(none)"); 5]);
}
