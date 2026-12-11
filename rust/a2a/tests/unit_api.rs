// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The crate's public surface (FR-RPP13): every public future is `Send`, asserted at compile time;
//! and its README (FR-RPP15), which is the crate's documentation.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aConnection, A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport, ToolContext};
use serde_json::json;
use std::sync::Arc;

/// Compiles only for a `Send` value.
fn send<T: Send>(value: T) -> T {
    value
}

struct Nowhere;

impl HttpTransport for Nowhere {
    fn send(&self, _: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let refused: BoxError = "nothing is sent".into();
        future::ready(Err(refused)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// FR-RPP13: given the public items of lugos-a2a, when their futures are built, then each is Send
/// (a compile-time assertion), and the connection and its options cross threads
#[test]
fn every_public_future_is_send() {
    let options: A2aOptions = A2aOptions::new(support::AGENT_URL, Arc::new(Nowhere));
    let connecting = send(connect_a2a(options));
    assert!(futures::executor::block_on(connecting).is_err());

    let (_, connection) = support::connect_with(
        support::server(support::agent_card(json!({})), &support::TckExecutor::new()),
        |_| {},
    );
    let connection: A2aConnection = send(connection);
    let ctx = ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "run-1:1:0".to_owned());
    let input = json!({ "message": "tck-complete-task" });
    let approval = send(connection.tool.needs_approval(&input, &ctx));
    assert_eq!(futures::executor::block_on(approval).ok(), Some(false));
    let executed = send(connection.tool.execute(input, ctx));
    assert!(futures::executor::block_on(executed).is_ok());
    let crossed = std::thread::spawn(move || connection.card.name).join().expect("joined");
    assert_eq!(crossed, "Weather Agent");
}

/// FR-RPP15: given rust/a2a/README.md, when it is read as the crate's documentation, then it has
/// the purpose, the install section, a minimal example over a fake transport, the API surface and
/// the non-goals; its status line says not published and its install section installs from the
/// repository with no cargo add lugos-a2a from crates.io; it says that a 3xx is refused only if the
/// transport returns redirects, and how a tool call is aborted
#[test]
fn the_readme_is_the_documentation() {
    let readme = include_str!("../README.md");
    let lib = include_str!("../src/lib.rs");
    assert!(lib.contains("#![doc = include_str!(\"../README.md\")]"));
    for heading in ["## Purpose", "## Install", "## Example", "## API surface", "## Non-goals"] {
        assert!(readme.contains(&format!("\n{heading}\n")), "{heading}");
    }
    let status = readme.lines().find(|line| line.starts_with("> **Status")).unwrap_or_default();
    assert!(status.contains("not published"), "{status}");
    let install = readme
        .split("## Install")
        .nth(1)
        .and_then(|rest| rest.split("\n## ").next())
        .unwrap_or_default();
    assert!(
        install.contains("cargo add --git https://github.com/belenos-org/lugos lugos-a2a"),
        "{install}"
    );
    assert!(!readme.contains("cargo add lugos-a2a"));
    assert!(readme.contains("only if your transport returns redirects"));
    assert!(readme.contains("**Abort.**") && readme.contains("residual()"));
    assert!(readme.contains("```rust") && readme.contains("impl HttpTransport for"));
}
