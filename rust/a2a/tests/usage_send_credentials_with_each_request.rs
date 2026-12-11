// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/send-credentials-with-each-request.test.ts
//!
//! Task: send credentials to the remote agent, and rotate them without reconnecting. Guide:
//! docs/guides/a2a.md, "The steps" (step 2). The `headers` callback is read at each request, the
//! card's included, so a rotated token is used at once. `A2A-Version` and `Content-Type` are set by
//! lugos: returning either, in any case, is refused.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aConnection, A2aError, A2aOptions, Headers, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{call_once, respond_json};

fn card() -> Value {
    json!({
        "name": "weather",
        "supportedInterfaces": [
            { "url": "http://weather.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
    })
}

/// A remote agent that records the `authorization` header of each request.
#[derive(Default)]
struct RemoteAgent {
    seen: Mutex<Vec<(String, Option<String>)>>,
}

impl RemoteAgent {
    fn seen(&self) -> Vec<(String, Option<String>)> {
        self.seen.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for RemoteAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let authorization = request
            .headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))
            .map(|(_, value)| value.clone());
        self.seen.lock().expect("unpoisoned").push((request.method.clone(), authorization));
        if request.method == "GET" {
            return future::ready(Ok(respond_json(200, &card()))).boxed();
        }
        let sent: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        let task = json!({
            "id": "task-1",
            "contextId": "context-1",
            "status": { "state": "TASK_STATE_COMPLETED" },
            "artifacts": [{ "artifactId": "a", "parts": [{ "text": "Sunny." }] }],
        });
        let body = json!({ "jsonrpc": "2.0", "id": sent["id"], "result": { "task": task } });
        future::ready(Ok(respond_json(200, &body))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

fn connect(remote: &Arc<RemoteAgent>, headers: Headers) -> Result<A2aConnection, A2aError> {
    let mut options: A2aOptions = A2aOptions::new("http://weather.test", remote.clone());
    options.headers = Some(headers);
    block_on(connect_a2a(options))
}

/// given a headers callback whose token rotates, when connecting and calling the tool twice, then
/// each request carries the token read for it; a callback returning A2A-Version or Content-Type is
/// refused with LugosConfigError at connection, and with tool_failed when a later read returns one,
/// and nothing is sent
#[test]
fn credentials() {
    let remote = Arc::new(RemoteAgent::default());
    let reads = Arc::new(AtomicUsize::new(0));
    let rotating: Headers = Arc::new(move || {
        let read = reads.fetch_add(1, Ordering::SeqCst) + 1;
        vec![("authorization".to_owned(), format!("Bearer token-{read}"))]
    });
    let connection = connect(&remote, rotating).expect("connected");
    call_once(&connection.tool, "Lyon?");
    call_once(&connection.tool, "Lyon?");
    let seen = |method: &str, token: &str| (method.to_owned(), Some(token.to_owned()));
    assert_eq!(
        remote.seen(),
        [
            seen("GET", "Bearer token-1"),
            seen("POST", "Bearer token-2"),
            seen("POST", "Bearer token-3"),
        ]
    );

    // lugos sets A2A-Version and Content-Type itself: a callback returning either is refused.
    for name in ["A2A-Version", "Content-Type", "content-type"] {
        let refusing = Arc::new(RemoteAgent::default());
        let reserved: Headers = Arc::new(move || vec![(name.to_owned(), "x".to_owned())]);
        let error =
            connect(&refusing, reserved).err().unwrap_or_else(|| panic!("{name} connected"));
        assert_eq!(error.name(), "LugosConfigError", "{name}");
        assert!(error.to_string().contains(name), "{name}: {error}");
        assert_eq!(refusing.seen(), [], "{name}");
    }

    // Every read is checked: a reserved header returned later ends that tool call.
    let later = Arc::new(RemoteAgent::default());
    let later_reads = Arc::new(AtomicUsize::new(0));
    let headers: Headers = Arc::new(move || {
        if later_reads.fetch_add(1, Ordering::SeqCst) == 0 {
            vec![]
        } else {
            vec![("a2a-version".to_owned(), "0.3".to_owned())]
        }
    });
    let connected = connect(&later, headers).expect("connected");
    let (_, results) = call_once(&connected.tool, "Lyon?");
    let result = results.first().expect("a tool result");
    assert_eq!(result["kind"], "error");
    assert_eq!(result["output"]["code"], "tool_failed");
    assert!(
        result["output"]["message"].as_str().unwrap_or_default().contains("a2a-version"),
        "{result}"
    );
    let methods: Vec<String> = later.seen().into_iter().map(|(method, _)| method).collect();
    assert_eq!(methods, ["GET"]);
}
