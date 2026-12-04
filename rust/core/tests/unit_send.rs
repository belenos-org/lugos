// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The futures and streams of lugos-core are `Send`, so that a multi-threaded executor can drive
//! them (ADR 0018, section 7). The assertions are generic bounds: a type that is not `Send` does
//! not compile. `HttpTransport` is provider-http's, asserted there.

mod support;

use futures::executor::block_on;
use lugos_core::{Agent, Budget, ModelPort, ModelRequest, RunOptions, ToolContext, define_agent};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, returning, settings, text};

/// Compiles only for a `Send` value.
fn send<T: Send>(value: T) -> T {
    value
}

/// Compiles only for a `Send` and `Sync` type.
fn shared<T: Send + Sync>() {}

/// FR-LANG27: given an agent, its run handle, the run's result future, its residual future and
/// the futures of a model port and a tool, when they are bound by Send, then they compile and run
#[test]
fn run_handle_and_port_futures_are_send() {
    shared::<Agent>();
    let model = Arc::new(ScriptedModel::new(vec![text(&["Unused."]), text(&["Hi."])]));
    let stream = send(model.stream(ModelRequest::default()));
    drop(stream);
    let tool = returning::<()>("look", json!("seen")).arc();
    let ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    let executed = send(tool.execute(json!({}), ctx));
    assert!(block_on(executed).is_ok());
    let agent = define_agent(model, Budget::new(1), settings::<()>("a")).expect("a valid agent");
    let mut handle = send(agent.run("Hi", RunOptions::default()).expect("the run starts"));
    let residual = send(handle.residual());
    let result = send(handle.result());
    assert_eq!(block_on(result).output, Some(json!("Hi.")));
    block_on(residual);
}
