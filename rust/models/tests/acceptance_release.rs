// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT9 (M18; ADR 0021, section 4): a Rust rate-limited model releases its limiter's slot
//! exactly once, whether its stream ends, ends with an error, or is dropped mid-way, which is a
//! Rust model call's abort (divergence D-36).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::ModelPort;
use lugos_models::rate_limited;
use serde_json::json;
use support::{Logged, collect, parts, replying, request};

/// FR-PRT9: given a Rust rate-limited model whose stream ends, errors, or is dropped mid-way, when
/// the limiter's releases are counted, then exactly one release in each case
#[test]
fn one_release_when_the_stream_ends_errors_or_is_dropped() {
    let ended = Logged::new(replying(vec![support::stop(1, 1)]));
    let model = rate_limited(ended.port.clone(), ended.limiter.clone());
    let mut stream = model.stream(request("Hi"));
    assert_eq!(block_on(stream.by_ref().collect::<Vec<_>>()).len(), 1);
    assert_eq!(ended.releases(), 1);
    drop(stream);
    assert_eq!(ended.releases(), 1, "dropping an ended stream releases nothing more");

    let errored = Logged::new(replying(parts(
        json!([{ "type": "error", "error": { "message": "overloaded" } }]),
    )));
    collect(&rate_limited(errored.port.clone(), errored.limiter.clone()), request("Hi"));
    assert_eq!(errored.releases(), 1);

    let dropped = Logged::new(replying(parts(json!([
        { "type": "text-delta", "delta": "Hel" },
        { "type": "text-delta", "delta": "lo" },
    ]))));
    let model = rate_limited(dropped.port.clone(), dropped.limiter.clone());
    let mut stream = model.stream(request("Hi"));
    assert!(block_on(stream.next()).is_some());
    assert_eq!(dropped.releases(), 0);
    drop(stream);
    assert_eq!(dropped.releases(), 1);

    // Dropped while acquiring: no slot was given, so nothing is released and no port is called.
    let waiting = Logged::new(replying(vec![]));
    let model = rate_limited(waiting.port.clone(), waiting.limiter.clone());
    let mut stream = model.stream(request("Hi"));
    assert!(futures::FutureExt::now_or_never(stream.next()).is_none());
    drop(stream);
    assert_eq!((waiting.releases(), waiting.port.calls()), (0, 0));
}
