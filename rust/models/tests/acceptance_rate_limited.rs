// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/rate-limited.test.ts
//!
//! FR-RES19: rate_limited waits for the caller's limiter before the port is called, releases its
//! slot exactly once however the stream ends, and reports usage. A Rust model call is aborted by
//! dropping its stream (D-3), which releases the slot (`Drop`, divergence D-36); a release
//! returns `()`, so the reference's release that throws has no counterpart (D-36).

mod support;

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::{FutureExt, StreamExt};
use lugos_core::{AbortController, BoxError, ModelPort, ModelRequest, RunOptions, StopReason};
use lugos_models::{RateLimiter, Release, rate_limited};
use serde_json::json;
use std::sync::Arc;
use support::{Logged, collect, lock, part, parts, pending, replying, request};

fn finish() -> lugos_core::ModelStreamPart {
    support::stop(7, 3)
}

/// FR-RES19: given a model call that ends with a finish, when it streams, then acquire settles
/// before the port is called, record receives the finish usage before the finish is yielded, and
/// release is called once
#[test]
fn acquire_record_and_release_in_order() {
    let logged = Logged::new(replying(vec![
        part(json!({ "type": "text-delta", "delta": "Hello" })),
        finish(),
    ]));
    let model = rate_limited(logged.port.clone(), logged.limiter.clone());
    block_on(async {
        let mut stream = model.stream(request("Hi"));
        while let Some(part) = stream.next().await {
            let kind = serde_json::to_value(&part).expect("JSON")["type"].clone();
            lock(&logged.log).push(format!("yielded {}", kind.as_str().unwrap_or_default()));
        }
    });
    assert_eq!(
        logged.log(),
        [
            "acquire",
            "acquired",
            "port called",
            "yielded text-delta",
            r#"record {"inputTokens":7,"outputTokens":3}"#,
            "yielded finish",
            "release",
        ]
    );
    assert_eq!(model.id(), "host:model");
}

/// FR-RES19: given model calls that end with an error part, a throw, an abort and an early break,
/// when each streams, then release is called exactly once in each
#[test]
fn release_once_however_the_stream_ends() {
    let error_part = Logged::new(replying(parts(
        json!([{ "type": "error", "error": { "message": "overloaded" } }]),
    )));
    collect(&rate_limited(error_part.port.clone(), error_part.limiter.clone()), request("Hi"));
    assert_eq!(error_part.releases(), 1);

    // A Rust stream's failure after a part is an error part.
    let thrown = Logged::new(replying(parts(json!([
        { "type": "text-delta", "delta": "Hel" },
        { "type": "error", "error": { "message": "connection reset" } },
    ]))));
    collect(&rate_limited(thrown.port.clone(), thrown.limiter.clone()), request("Hi"));
    assert_eq!(thrown.releases(), 1);

    // An abort drops the stream after its first part.
    let tail = parts(json!([{ "type": "text-delta", "delta": "Hel" }]));
    let aborted = Logged::new(Arc::new(move |_| {
        futures::stream::iter(tail.clone()).chain(futures::stream::pending()).boxed()
    }));
    let model = rate_limited(aborted.port.clone(), aborted.limiter.clone());
    block_on(async {
        let mut stream = model.stream(request("Hi"));
        assert!(stream.next().await.is_some());
        assert_eq!(aborted.releases(), 0);
        drop(stream);
    });
    assert_eq!(aborted.releases(), 1);

    let broken = Logged::new(replying(parts(json!([
        { "type": "text-delta", "delta": "Hel" },
        { "type": "text-delta", "delta": "lo" },
    ]))));
    let model = rate_limited(broken.port.clone(), broken.limiter.clone());
    block_on(async { model.stream(request("Hi")).next().await });
    assert_eq!(broken.releases(), 1);
}

/// FR-RES19: given an inner port that never settles, consumed by an agent run whose signal is
/// aborted, when it aborts, then release is called once on the abort event, before the inner port
/// settles, and the run ends aborted
#[test]
fn an_aborted_run_releases_once() {
    let logged = Logged::new(pending());
    let model = rate_limited(logged.port.clone(), logged.limiter.clone());
    let agent = support::agent(Arc::new(model), "support", 1);
    let controller = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut result = agent.run("Hi", options).expect("the run starts").result().boxed();
    for _ in 0..100 {
        if logged.port.calls() == 1 {
            break;
        }
        assert!((&mut result).now_or_never().is_none());
    }
    assert_eq!(logged.port.calls(), 1);
    assert_eq!(logged.releases(), 0);
    controller.abort();
    // The run drops the model stream at its next poll: the abort of a Rust model call.
    let result = block_on(result);
    assert_eq!(logged.releases(), 1);
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
}

/// A limiter whose `acquire` fails.
struct Refusing;

impl RateLimiter for Refusing {
    fn acquire<'a>(
        &'a self,
        _request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<Release>, BoxError>> {
        futures::future::ready(Err("user left".into())).boxed()
    }
}

/// FR-RES19: given an acquire that rejects with signal.reason, when the model call streams, then
/// the stream rejects with it and the port is never called
#[test]
fn a_failed_acquire_calls_no_port() {
    let port = support::Counting::new("host:model", replying(vec![finish()]));
    let model = rate_limited(port.clone(), Arc::new(Refusing));
    // A Rust request has no signal (D-3): the limiter's failure is the stream's one error part.
    assert_eq!(
        collect(&model, request("Hi")),
        parts(
            json!([{ "type": "error", "error": { "name": "Error", "message": "user left" }, "requestSent": false }])
        )
    );
    assert_eq!(port.calls(), 0);
}
