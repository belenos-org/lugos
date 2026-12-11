// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/abort-a-tool-call.test.ts
//!
//! Task: stop a run while a server's tool call is in flight. The run ends at once, aborted; the
//! tool call still running moves to `RunHandle::residual()`, and driving it (or dropping it) drops
//! the `tools/call` request's future, as the reference's `fetch` sees its signal aborted. Rust has
//! no request signal: dropping the future is how the transport abandons it.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::task::noop_waker_ref;
use lugos_core::{AbortController, AgentEvent, RunOptions, RunResult, StopReason};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::task::{Context, Poll};
use support::{McpServer, call_turn, scripted_agent, tool};

/// FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is aborted,
/// then the tools/call request’s signal is aborted and the run ends aborted
#[test]
fn fr_mcp5_stop_a_run_during_a_tool_call() {
    // The server never answers its tool: the request stays in flight until it is dropped.
    let slow = tool("slow", Some("Never answers."), json!({}));
    let server = Arc::new(McpServer::new("slow", vec![slow]).answering(|_, _, _| None));
    let connection: McpConnection =
        block_on(connect_mcp(McpOptions::new("http://slow.test/mcp", server.clone())))
            .expect("connected");
    let (agent, _) = scripted_agent(
        &connection.tools,
        vec![call_turn(&[("slow", json!({}))])],
        "w-",
        "waiter",
        2,
    );
    let controller = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut handle = agent.run("Wait.", options).expect("a run");
    let residual = handle.residual();

    // Step the run until the server holds the tool call, then abort.
    let mut context = Context::from_waker(noop_waker_ref());
    let mut events = Vec::new();
    for _ in 0..1000 {
        if !server.calls("tools/call").is_empty() {
            break;
        }
        if let Poll::Ready(Some(event)) = handle.poll_next_unpin(&mut context) {
            events.push(event);
        }
    }
    assert_eq!(server.calls("tools/call").len(), 1);
    controller.abort();
    events.extend(block_on(handle.collect::<Vec<AgentEvent>>()));

    assert_eq!(RunResult::from_events(&events).stop_reason, Some(StopReason::Aborted));
    // Driving the residual tool call lets it see the signal: its request is dropped.
    block_on(residual);
    assert!(server.dropped.load(Ordering::SeqCst), "the tools/call request was dropped");
    assert_eq!(server.calls("tools/call").len(), 1);
    connection.close();
}
