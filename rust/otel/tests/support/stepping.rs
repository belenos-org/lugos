// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A clock that steps back, and the events of a run traced under it (`lugos-9tm.2`).

use super::event;
use lugos_core::{AgentEvent, Clock};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};

/// A clock that starts at `10_000` ms and steps back 100 ms at each reading.
pub struct SteppingBack(pub AtomicU64);

impl Clock for SteppingBack {
    fn now(&self) -> u64 {
        self.0.fetch_sub(100, Ordering::SeqCst)
    }
}

/// A clock at `10_000` ms that steps back.
pub fn stepping_back() -> SteppingBack {
    SteppingBack(AtomicU64::new(10_000))
}

/// The events of a run with chunks, a tool call and two model calls.
pub fn events() -> Vec<AgentEvent> {
    let usage = json!({ "type": "usage", "usage": { "inputTokens": 10, "outputTokens": 5 } });
    [
        json!({ "type": "run.started", "runId": "run-1", "agent": "reader", "model": "p:m" }),
        json!({ "type": "step.started", "step": 1 }),
        json!({ "type": "text.delta", "messageId": "m1", "delta": "a" }),
        json!({ "type": "text.delta", "messageId": "m1", "delta": "b" }),
        usage.clone(),
        json!({ "type": "tool.call", "call": { "callId": "c1", "name": "lookup", "input": "{}" } }),
        json!({ "type": "tool.result", "result": {
            "callId": "c1", "name": "lookup", "kind": "value", "output": { "ok": true } } }),
        json!({ "type": "step.started", "step": 2 }),
        usage,
        json!({ "type": "run.finished", "stopReason": "end", "output": "done" }),
    ]
    .into_iter()
    .map(event)
    .collect()
}
