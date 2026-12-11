// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts
//!
//! Task: find, in your traces, the model call that made a run fail (`lugos-9tm.5`). A run fails
//! with run.error; when the model call itself failed (a stream cut before its finish, or a
//! provider error), its `chat` span ends with status ERROR and the same error.type as the agent
//! span, so a trace viewer shows which step failed. A run that fails after a complete reply leaves
//! the chat span UNSET. The recording tracer is the application's. It mirrors the reference's new
//! `find-the-failed-model-call-in-spans.test.ts`, which the pin does not hold yet.

mod support;

use futures::executor::block_on;
use lugos_core::RunOptions;
use lugos_otel::{TraceOptions, traced_agent};
use serde_json::{Value, json};
use support::{RecordingTracer, agent_with, turn};

/// The error status and error.type of the chat and agent spans of one traced run of `parts`.
fn outcomes(parts: Value) -> Vec<(bool, Value)> {
    let tracer = RecordingTracer::default();
    let agent = agent_with::<()>("support", "fake:model", vec![turn(parts)], 2, |_| {});
    let traced = traced_agent(agent, TraceOptions::new(tracer.clone()));
    block_on(traced.run("Go", RunOptions::default()).expect("starts").result());
    ["chat model", "invoke_agent support"]
        .iter()
        .map(|name| {
            let span = tracer.only(name);
            (span.error, span.attr("error.type"))
        })
        .collect()
}

/// given a model stream cut before its finish, and a model call that fails with a provider error,
/// when each traced run ends with run.error, then the chat span of the failed model call ends with
/// status ERROR and the error code as error.type, as the agent span does
#[test]
fn the_failed_model_call_ends_its_chat_span_as_an_error() {
    let cut = outcomes(json!([{ "type": "text-delta", "delta": "Half" }]));
    assert_eq!(cut, [(true, json!("model_incomplete")), (true, json!("model_incomplete"))]);

    let error = json!({ "name": "LugosError", "code": "provider_unavailable", "message": "down" });
    let down = outcomes(json!([{ "type": "error", "error": error }]));
    let expected = json!("provider_unavailable");
    assert_eq!(down, [(true, expected.clone()), (true, expected)]);
}
