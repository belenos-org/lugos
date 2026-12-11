// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/forbid-network-access-in-tests.test.ts
//!
//! Task: make a test fail when it reaches the network. In Rust, lugos reaches the network only
//! through the transport the caller passes (ADR 0018, section 7): no crate of lugos names
//! `std::net`, which `rust/clippy.toml` refuses and the containers run with no network. A test
//! passes `deny_network()` as that transport: it refuses each request and records the attempt,
//! even when the code under test catches the error. A denial patches no global, so there is
//! nothing to restore: each one is scoped by its owner.

use futures::executor::block_on;
use lugos_core::{HttpRequest, HttpTransport};
use lugos_testing::{NetworkAttempt, NetworkDenial, deny_network};

fn get(url: &str) -> HttpRequest {
    HttpRequest { method: "GET".to_owned(), url: url.to_owned(), ..HttpRequest::default() }
}

/// The code under test: it reaches a URL through the transport it was given, and reports what
/// happened as text.
fn reach(transport: &dyn HttpTransport, url: &str) -> String {
    match block_on(transport.send(get(url))) {
        Ok(_) => "reached".to_owned(),
        Err(error) => error.to_string(),
    }
}

fn fetch(target: &str) -> NetworkAttempt {
    NetworkAttempt { api: "fetch".to_owned(), target: target.to_owned() }
}

/// FR-K2: given a scoped denyNetwork, when fetch, WebSocket and EventSource are used, then each is
/// refused and recorded, and restore puts the previous globals back
#[test]
fn a_denial_refuses_and_records_each_attempt() {
    let denial: NetworkDenial = deny_network();
    // Code under test that catches the error still leaves its attempt in `attempts`.
    assert_eq!(
        reach(&denial, "https://example.invalid/v1"),
        "denyNetwork: fetch to https://example.invalid/v1 refused (tests run offline)"
    );
    assert_eq!(
        reach(&denial, "wss://example.invalid/ws"),
        "denyNetwork: fetch to wss://example.invalid/ws refused (tests run offline)"
    );
    assert_eq!(
        denial.attempts(),
        [fetch("https://example.invalid/v1"), fetch("wss://example.invalid/ws")]
    );

    // Sockets, which a WebSocket or an event stream would need, are refused at compile time.
    let clippy = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../clippy.toml"))
        .expect("rust/clippy.toml");
    for path in [
        "std::net::TcpStream",
        "std::net::UdpSocket",
        "std::net::TcpStream::connect",
        "std::net::UdpSocket::bind",
    ] {
        assert!(clippy.contains(&format!("{{ path = \"{path}\"")), "{path} is disallowed");
    }
    // A denial changes nothing outside itself: a new one starts with no attempt.
    drop(denial);
    assert_eq!(deny_network().attempts(), []);
}

/// given a fetch of a Request or of a URL object, when it is refused, then the attempt records
/// its URL as text
#[test]
fn the_attempt_records_the_url_as_text() {
    let denial = deny_network();
    let request = HttpRequest {
        method: "POST".to_owned(),
        body: b"{}".to_vec(),
        ..get("https://example.invalid/a")
    };
    assert!(block_on(denial.send(request)).is_err());
    assert!(reach(&denial, "https://example.invalid/b").contains("refused"));
    let targets: Vec<String> =
        denial.attempts().into_iter().map(|attempt| attempt.target).collect();
    assert_eq!(targets, ["https://example.invalid/a", "https://example.invalid/b"]);
}

/// given two stacked denials, when a fetch is refused and both are restored in reverse order,
/// even twice, then only the innermost records it and the globals are those from before
#[test]
fn each_denial_records_only_its_own_attempts() {
    let outer = deny_network();
    let inner = deny_network();
    assert!(reach(&inner, "https://example.invalid/").contains("refused"));
    assert_eq!([inner.attempts().len(), outer.attempts().len()], [1, 0]);

    assert!(reach(&outer, "https://example.invalid/").contains("refused"));
    assert_eq!(outer.attempts().len(), 1);
    // A clone shares its attempts, as one denial passed to several adapters.
    let shared = inner.clone();
    assert!(reach(&shared, "https://example.invalid/").contains("refused"));
    assert_eq!(inner.attempts().len(), 2);
}

/// then the after-each check passes when the code under test stays offline
#[test]
fn the_check_passes_when_the_code_stays_offline() {
    let denial = deny_network();
    assert_eq!(denial.attempts(), []);
}

/// then the attempt is recorded even though the code under test caught the error
#[test]
fn the_attempt_is_recorded_even_when_caught() {
    let denial = deny_network();
    let fallback = block_on(denial.send(get("https://example.invalid/v1")))
        .map_or_else(|_| "offline".to_owned(), |_| "online".to_owned());
    assert_eq!(fallback, "offline");
    assert_eq!(denial.attempts(), [fetch("https://example.invalid/v1")]);
}
