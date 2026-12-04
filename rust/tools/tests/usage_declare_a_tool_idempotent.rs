// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/declare-a-tool-idempotent.test.ts
//!
//! Task: declare that a tool may run again safely. A Rust tool's `idempotent` is a `bool`: an
//! absent declaration is `false`, the trait's default, which the core treats as the reference
//! treats an absent one.

use futures::FutureExt;
use lugos_core::{Effect, ToolOutput};
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde_json::{Value, json};

fn notify() -> ToolDefinition {
    let schema = json!({ "type": "object", "properties": { "memberId": { "type": "string" } }, "required": ["memberId"] });
    ToolDefinition::new(
        "notify_member",
        "Tell a member their book is ready.",
        ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok),
        Effect::External,
        |input: Value, _ctx| {
            let text = format!("notified {}", input["memberId"]);
            futures::future::ready(Ok(ToolOutput::Value(json!(text)))).boxed()
        },
    )
}

/// FR-IK2: given defineTool with effect: 'external' and idempotent: true, idempotent: false, and
/// the same definition without idempotent, when the tools are built, then idempotent is true,
/// false, and absent
#[test]
fn idempotent_is_declared() {
    let mut idempotent = notify();
    idempotent.idempotent = true;
    assert!(define_tool(idempotent).expect("a tool").idempotent());
    // false is kept: a durable run never executes this tool again after an unknown outcome.
    let mut not_idempotent = notify();
    not_idempotent.idempotent = false;
    assert!(!define_tool(not_idempotent).expect("a tool").idempotent());
    assert!(!define_tool(notify()).expect("a tool").idempotent());
}
