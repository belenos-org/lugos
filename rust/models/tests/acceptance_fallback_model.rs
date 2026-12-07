// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/fallback-model.test.ts
//!
//! FR-RES13 and FR-RES14: fallback_model switches ports only before the first part, and by
//! default only on an error with `retryable: true`. A Rust model stream cannot reject: a port's
//! failure is an `error` part, so the reference's "throws before any part" is an `error` part
//! with no `requestSent`, and its rejection is that part passed through. A model call is aborted
//! by dropping its stream, so the rows about the signal's reason have no counterpart (D-3).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{ErrorCode, ModelPort, ModelStreamPart};
use lugos_models::{FallbackOptions, fallback_model};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Counting, Gate, collect, part, parts, replying, request};

fn retryable_part() -> ModelStreamPart {
    part(
        json!({ "type": "error", "error": { "message": "overloaded", "retryable": true }, "requestSent": true }),
    )
}

fn permanent_part() -> ModelStreamPart {
    part(json!({
        "type": "error",
        "error": { "message": "unauthorized", "retryable": false, "status": 401 },
        "requestSent": true,
    }))
}

/// The Rust form of a throw before any part: an `error` part, with no `requestSent`.
fn thrown(error: Value) -> ModelStreamPart {
    part(json!({ "type": "error", "error": error }))
}

fn answer() -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "text-delta", "delta": "from b" },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 3, "outputTokens": 2 } },
    ]))
}

fn pair(a: &Arc<Counting>, b: &Arc<Counting>) -> Vec<Arc<dyn ModelPort>> {
    vec![a.clone(), b.clone()]
}

fn always(answer: bool) -> FallbackOptions {
    let mut options = FallbackOptions::default();
    options.should_fall_back = Some(Arc::new(move |_: &Value| answer));
    options
}

fn streamed(ports: Vec<Arc<dyn ModelPort>>, options: FallbackOptions) -> Vec<ModelStreamPart> {
    let model = fallback_model(ports, options).expect("a valid fallback");
    collect(&model, request("Hi"))
}

/// FR-RES13: given row 1, a throws a retryable error before any part, when fallbackModel streams
/// with the default predicate, then it yields b’s parts, deep-equal to b alone, and calls a once
/// and b once
#[test]
fn row_1() {
    let a = Counting::new(
        "a:x",
        replying(vec![thrown(json!({ "message": "overloaded", "retryable": true }))]),
    );
    let b = Counting::new("b:y", replying(answer()));
    let alone = collect(Counting::new("b:y", replying(answer())).as_ref(), request("Hi"));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), alone);
    assert_eq!([a.calls(), b.calls()], [1, 1]);
}

/// FR-RES13: given row 2, a yields a retryable error part first, when fallbackModel streams with
/// the default predicate, then it yields b’s parts and not a’s error part, and calls a once and b
/// once
#[test]
fn row_2() {
    let a = Counting::new("a:x", replying(vec![retryable_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), answer());
    assert_eq!([a.calls(), b.calls()], [1, 1]);
}

/// FR-RES13: given row 3, a yields a permanent error part first (a 401), when fallbackModel
/// streams with the default predicate, then it yields a’s error part and nothing more, and never
/// calls b
#[test]
fn row_3() {
    let a = Counting::new("a:x", replying(vec![permanent_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [permanent_part()]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 4, a throws a plain Error with no retryable, when fallbackModel streams
/// with the default predicate, then it rejects with that error and never calls b
#[test]
fn row_4() {
    let plain = thrown(json!({ "name": "Error", "message": "bad request" }));
    let a = Counting::new("a:x", replying(vec![plain.clone()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [plain]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 5, a yields a text-delta then a retryable error part, when fallbackModel
/// streams with the default predicate, then it yields both parts as a yielded them and never
/// calls b
#[test]
fn row_5() {
    let delta = part(json!({ "type": "text-delta", "delta": "Hel" }));
    let a = Counting::new("a:x", replying(vec![delta.clone(), retryable_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [delta, retryable_part()]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 6, a yields provider-data then a retryable error part, when fallbackModel
/// streams with the default predicate, then it yields both parts as a yielded them and never
/// calls b
#[test]
fn row_6() {
    let data = part(json!({ "type": "provider-data", "source": "a", "data": { "id": "r1" } }));
    let a = Counting::new("a:x", replying(vec![data.clone(), retryable_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [data, retryable_part()]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 9, a and then b yield a retryable error part first, when fallbackModel
/// streams with the default predicate, then it yields b’s error part in b’s form and calls a once
/// and b once
#[test]
fn row_9() {
    let b_part = part(
        json!({ "type": "error", "error": { "message": "overloaded", "retryable": true }, "requestSent": false }),
    );
    let a = Counting::new("a:x", replying(vec![retryable_part()]));
    let b = Counting::new("b:y", replying(vec![b_part.clone()]));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [b_part]);
    assert_eq!([a.calls(), b.calls()], [1, 1]);
}

/// FR-RES13: given row 10, a yields a retryable error part first and b throws a retryable error,
/// when fallbackModel streams with the default predicate, then it rejects with b’s error and
/// calls a once and b once
#[test]
fn row_10() {
    let b_error = thrown(json!({ "message": "b overloaded", "retryable": true }));
    let a = Counting::new("a:x", replying(vec![retryable_part()]));
    let b = Counting::new("b:y", replying(vec![b_error.clone()]));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), [b_error]);
    assert_eq!([a.calls(), b.calls()], [1, 1]);
}

/// FR-RES13: given row 11, a yields a permanent error part first, when fallbackModel streams with
/// the predicate () => true, then it yields b’s parts and calls a once and b once
#[test]
fn row_11() {
    let a = Counting::new("a:x", replying(vec![permanent_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), always(true)), answer());
    assert_eq!([a.calls(), b.calls()], [1, 1]);
}

/// FR-RES13: given row 12, a yields a retryable error part first, when fallbackModel streams with
/// the predicate () => false, then it yields a’s error part and never calls b
#[test]
fn row_12() {
    let a = Counting::new("a:x", replying(vec![retryable_part()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), always(false)), [retryable_part()]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 13, a yields a finish content-filter with no other part, when
/// fallbackModel streams with the predicate () => true, then it yields a’s finish, since a finish
/// is never a reason to fall back, and never calls b
#[test]
fn row_13() {
    let refusal = part(json!({
        "type": "finish",
        "finishReason": { "unified": "content-filter", "raw": "refusal" },
    }));
    let a = Counting::new("a:x", replying(vec![refusal.clone()]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), always(true)), [refusal]);
    assert_eq!([a.calls(), b.calls()], [1, 0]);
}

/// FR-RES13: given row 15, a completes with zero parts, when fallbackModel streams with the
/// default predicate, then the empty stream passes through unchanged, b is never called, and an
/// agent reports the missing finish
#[test]
fn row_15() {
    let a = Counting::new("a:x", replying(vec![]));
    let b = Counting::new("b:y", replying(answer()));
    assert_eq!(streamed(pair(&a, &b), FallbackOptions::default()), []);
    assert_eq!([a.calls(), b.calls()], [1, 0]);

    let model = fallback_model(pair(&a, &b), FallbackOptions::default()).expect("a valid fallback");
    let result = support::result(&support::agent(Arc::new(model), "empty", 1), "Hi");
    let code = result.error.and_then(|error| error.code);
    assert_eq!(code.as_deref(), Some(ErrorCode::ModelIncomplete.as_str()));
    assert_eq!([a.calls(), b.calls()], [2, 0]);
}

/// FR-RES14: given an empty list, when fallbackModel is built, then it throws LugosConfigError
#[test]
fn an_empty_list_is_a_config_error() {
    let error = fallback_model(vec![], FallbackOptions::default()).err().expect("an error");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
}

/// FR-RES14: given two ports a:x and b:y, when fallbackModel is built and an agent runs on it,
/// then its id is a:x and run.started.model is a:x
#[test]
fn the_id_is_the_first_ports() {
    let a = Counting::new("a:x", replying(vec![retryable_part()]));
    let b = Counting::new("b:y", replying(answer()));
    let model = fallback_model(pair(&a, &b), FallbackOptions::default()).expect("a valid fallback");
    assert_eq!(model.id(), "a:x");
    let events = support::events(&support::agent(Arc::new(model), "support", 1), "Hi");
    let started = events.iter().find(|event| event["type"] == "run.started").expect("run.started");
    assert_eq!(started["model"], "a:x");
    let last = events.last().expect("an event");
    assert_eq!((&last["type"], &last["stopReason"]), (&json!("run.finished"), &json!("end")));
}

/// FR-RES14: given three ports and an onFallBack, when the first two fail, then onFallBack
/// receives the error and the failing port once per switch
#[test]
fn on_fall_back_once_per_switch() {
    let retryable = json!({ "message": "overloaded", "retryable": true });
    let a = Counting::new("a:x", replying(vec![thrown(retryable.clone())]));
    let b = Counting::new("b:y", replying(vec![retryable_part()]));
    let c = Counting::new("c:z", replying(answer()));
    let switches = Arc::new(Mutex::new(Vec::<(Value, String)>::new()));
    let mut options = FallbackOptions::default();
    let seen = switches.clone();
    options.on_fall_back = Some(Arc::new(move |error: &Value, failed: &dyn ModelPort| {
        seen.lock().expect("unpoisoned").push((error.clone(), failed.id().to_owned()));
    }));
    let ports: Vec<Arc<dyn ModelPort>> = vec![a, b, c];
    assert_eq!(streamed(ports, options), answer());
    let switches = switches.lock().expect("unpoisoned").clone();
    assert_eq!(switches, [(retryable.clone(), "a:x".to_owned()), (retryable, "b:y".to_owned())]);
}

/// FR-RES14: given two concurrent streams through one fallbackModel whose first port fails only
/// on its first model call, when both stream, then they decide apart: one falls back and one does
/// not
#[test]
fn concurrent_streams_decide_apart() {
    let gate = Gate::new();
    let calls = Arc::new(Mutex::new(0));
    let held = gate.clone();
    let counter = calls.clone();
    let a = Counting::new(
        "a:x",
        Arc::new(move |_| {
            let call = {
                let mut calls = counter.lock().expect("unpoisoned");
                *calls += 1;
                *calls
            };
            let reply = if call == 1 {
                vec![retryable_part()]
            } else {
                parts(json!([
                    { "type": "text-delta", "delta": "from a" },
                    { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 3, "outputTokens": 2 } },
                ]))
            };
            futures::stream::once(held.wait())
                .flat_map(move |()| futures::stream::iter(reply.clone()))
                .boxed()
        }),
    );
    let b = Counting::new("b:y", replying(answer()));
    let switches = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = switches.clone();
    let mut options = FallbackOptions::default();
    options.on_fall_back = Some(Arc::new(move |_: &Value, failed: &dyn ModelPort| {
        seen.lock().expect("unpoisoned").push(failed.id().to_owned());
    }));
    let port = fallback_model(pair(&a, &b), options).expect("a valid fallback");
    let first = port.stream(request("Hi")).collect::<Vec<_>>();
    let second = port.stream(request("Hi")).collect::<Vec<_>>();
    let (one, two) = block_on(async {
        let both = futures::future::join(first, second);
        let open = async {
            support::after(2).await;
            gate.open();
        };
        futures::future::join(both, open).await.0
    });
    assert_eq!(one[0], part(json!({ "type": "text-delta", "delta": "from b" })));
    assert_eq!(two[0], part(json!({ "type": "text-delta", "delta": "from a" })));
    assert_eq!([a.calls(), b.calls()], [2, 1]);
    assert_eq!(*switches.lock().expect("unpoisoned"), ["a:x"]);
}
