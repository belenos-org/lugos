// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/fix-a-refused-tool-definition.test.ts
//!
//! Task: fix a tool definition that `define_tool` refuses. A broken definition is a
//! `config_invalid` error when the tool is defined, before any agent runs. Rust's types refuse the
//! reference's non-integer and non-finite numbers; lugos has no timer, so a time limit also needs
//! the caller's `timeout_signal` (divergence D-7).

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{AbortSignal, BoxError, Effect, ErrorCode, ToolContext, ToolOutput};
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde_json::{Value, json};
use std::sync::Arc;

fn none(_: Value, _: ToolContext) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
    futures::future::ready(Ok(ToolOutput::Value(json!([])))).boxed()
}

fn base() -> ToolDefinition {
    let schema = json!({ "type": "object", "properties": { "city": { "type": "string" } }, "required": ["city"] });
    let input = ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok);
    ToolDefinition::new("find_events", "List events in a city.", input, Effect::Read, none)
}

/// FR-TL5: given a maxResultBytes below the minimum of 64 or not an integer, when defineTool is
/// called, then it throws LugosConfigError naming the tool; 64 is accepted
#[test]
fn max_result_bytes_is_at_least_64() {
    let mut low = base();
    low.max_result_bytes = Some(63);
    let error = define_tool(low).err().expect("refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("find_events"), "{}", error.message);
    let mut exact = base();
    exact.max_result_bytes = Some(64);
    assert!(define_tool(exact).is_ok());
}

/// given a timeoutMs that is not a positive number, when defineTool is called, then it throws
/// LugosConfigError naming the tool
#[test]
fn timeout_ms_is_positive() {
    let never: Arc<dyn Fn(u64) -> AbortSignal + Send + Sync> = Arc::new(|_| AbortSignal::default());
    let mut zero = base();
    (zero.timeout_ms, zero.timeout_signal) = (Some(0), Some(Arc::clone(&never)));
    let error = define_tool(zero).err().expect("refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("find_events"), "{}", error.message);
    // Without the caller's timer, a time limit cannot fire.
    let mut untimed = base();
    untimed.timeout_ms = Some(1);
    assert_eq!(define_tool(untimed).err().expect("refused").code, ErrorCode::ConfigInvalid);
    let mut one = base();
    (one.timeout_ms, one.timeout_signal) = (Some(1), Some(never));
    assert!(define_tool(one).is_ok());
}
