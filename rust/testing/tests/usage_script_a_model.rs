// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/script-a-model.test.ts
//!
//! Task: script the model of an agent with `fake_model`, and check what each model call was sent:
//! turns in order, the recorded requests, and the error past the script. The runs of an agent on
//! a scripted model come with the runtime (M15 T15a); Rust aborts a model call by dropping its
//! stream, so the reference's abort test has no counterpart (divergence D-3).

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    Clock, FinishReason, IdGen, Message, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage,
    ToolCall, UnifiedFinishReason, UserPart,
};
use lugos_testing::{FakeModel, Turn, fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;

/// A model call as an agent sends it: the user's text, no tools, plain text out.
fn request(text: &str) -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages =
        vec![Message::User { content: vec![UserPart::Text { text: text.to_owned() }] }];
    request
}

fn finish(unified: UnifiedFinishReason, usage: Option<ReportedUsage>) -> ModelStreamPart {
    ModelStreamPart::Finish { finish_reason: FinishReason { unified, raw: None }, usage }
}

fn collect(model: &dyn ModelPort, request: ModelRequest) -> Vec<ModelStreamPart> {
    block_on(model.stream(request).collect())
}

/// FR-K1: given fakeModel(script), fixedClock and sequentialIds, when they are used past the
/// script, then scripted turns, times and ids are deterministic and the extra model call throws
#[test]
fn scripted_turns_times_and_ids_are_deterministic() {
    let usage = ReportedUsage { output_tokens: Some(1), ..ReportedUsage::default() };
    let first: Turn = vec![
        ModelStreamPart::TextDelta { delta: "hello".to_owned() },
        finish(UnifiedFinishReason::Stop, Some(usage)),
    ];
    // A turn is given as is, even an incomplete tool-call input: fake_model never repairs it.
    let call = ToolCall {
        call_id: "c1".to_owned(),
        name: "search".to_owned(),
        input: r#"{"q":"#.to_owned(),
    };
    let second: Turn =
        vec![ModelStreamPart::ToolCall(call), finish(UnifiedFinishReason::ToolCalls, None)];
    let model = fake_model(vec![first.clone(), second.clone()]);
    let clock = fixed_clock(1_000, 250);
    let ids = sequential_ids("run-");

    assert_eq!(collect(&model, request("one")), first);
    assert_eq!(collect(&model, request("two")), second);
    // The model call past the script fails at once, naming the model call and the script's
    // length: its stream yields one error part, which the run reports as run.error.
    let error = json!({
        "name": "Error",
        "message": "fakeModel: model call 3 has no scripted turn (the script has 2)",
    });
    let past = collect(&model, request("three"));
    assert!(
        matches!(&past[..], [ModelStreamPart::Error { error: found, .. }] if *found == error),
        "{past:?}"
    );
    // Every request is kept, in order, the failed one included.
    assert_eq!(model.requests(), ["one", "two", "three"].map(request));
    assert_eq!([clock.now(), clock.now(), clock.now()], [1_000, 1_250, 1_500]);
    assert_eq!([ids.next_id(), ids.next_id(), ids.next_id()], ["run-1", "run-2", "run-3"]);
}

/// given fakeModel without an id, when it is created, then it is a ModelPort with the id
/// fake:model, whose recorded requests the test cannot change
#[test]
fn the_default_id_and_a_copy_of_the_requests() {
    let model = fake_model(vec![]);
    assert_eq!(model.id(), "fake:model");
    assert_eq!(fake_model(vec![]).with_id("acme:small").id(), "acme:small");
    assert_eq!(model.requests(), []);

    // It is a ModelPort an agent takes, and the test still reads its requests.
    let shared: Arc<FakeModel> = Arc::new(fake_model(vec![]));
    let port: Arc<dyn ModelPort> = shared.clone();
    drop(port.stream(request("hi")));
    // requests() returns a copy: changing it leaves the model's record as it was.
    let mut copy = shared.requests();
    copy.push(request("forged"));
    assert_eq!(shared.requests(), [request("hi")]);
}
