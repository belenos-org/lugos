// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The futures of the caller's `HttpTransport` and the response body are `Send`, so that a
//! multi-threaded executor can drive them (ADR 0018, section 7). The assertions are generic
//! bounds: a type that is not `Send` does not compile.

mod support;

use futures::executor::block_on;
use futures::{StreamExt, future};
use lugos_provider_http::internal::post;
use lugos_provider_http::{HttpRequest, HttpTransport};
use support::{Scripted, reply};

/// Compiles only for a `Send` value.
fn send<T: Send>(value: T) -> T {
    value
}

/// FR-LANG27: given a transport the caller implements, when the futures of its `send` and `sleep`,
/// the body of its response and a post through it are bound by Send, then they compile and run
#[test]
fn transport_futures_are_send() {
    let transport = Scripted::new(vec![reply(200, &[], "ok")]);
    let sent = send(transport.send(HttpRequest::default()));
    let response = block_on(sent).expect("a response");
    let body = send(response.body);
    let chunks: Vec<_> = block_on(body.collect());
    assert_eq!(chunks.len(), 1);
    block_on(send(transport.sleep(5)));
    assert_eq!(transport.sleeps(), vec![5]);
    let posted = send(post(
        &transport,
        0,
        &|| 0.0,
        || future::ready(Ok::<_, ()>(HttpRequest::default())),
        |_| ((), false),
    ));
    assert!(block_on(posted).expect_err("no answer left").request_sent);
}
