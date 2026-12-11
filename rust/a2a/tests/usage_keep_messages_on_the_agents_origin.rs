// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/keep-messages-on-the-agents-origin.test.ts
//!
//! Task: make sure messages and credentials go only where you allowed. Guide: docs/guides/a2a.md,
//! "The steps" (step 2). A card is remote data: its endpoint must be on the origin (scheme, host
//! and port) of the URL you gave, unless you list another one in `origins`, and no redirect is ever
//! followed, so nothing can carry your messages elsewhere.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport, StopReason};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{call_turn, respond, respond_json, run, scripted_agent, text_turn};

/// A card whose only JSON-RPC interface is at `endpoint`.
fn card_at(endpoint: &str) -> Value {
    json!({
        "name": "weather",
        "supportedInterfaces": [{ "url": endpoint, "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }],
    })
}

/// The scheme and network location of `url`.
fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").expect("an absolute URL");
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    format!("{scheme}://{host}")
}

/// A transport serving `card`, answering `SendMessage` with a completed task, recording.
struct Serving {
    card: Value,
    requests: Mutex<Vec<(String, String)>>,
}

impl Serving {
    fn new(card: Value) -> Arc<Self> {
        Arc::new(Self { card, requests: Mutex::default() })
    }

    /// The method and URL of each request, in order.
    fn requests(&self) -> Vec<(String, String)> {
        self.requests.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Serving {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.requests
            .lock()
            .expect("unpoisoned")
            .push((request.method.clone(), request.url.clone()));
        if request.method == "GET" {
            return future::ready(Ok(respond_json(200, &self.card))).boxed();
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

/// A transport that answers every request with a redirect to another origin.
#[derive(Default)]
struct Redirecting {
    requests: Mutex<Vec<String>>,
}

impl HttpTransport for Redirecting {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.requests.lock().expect("unpoisoned").push(request.url);
        let mut response = respond(307, "", "text/plain");
        let location = "https://elsewhere.test/.well-known/agent-card.json".to_owned();
        response.headers.push(("location".to_owned(), location));
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// given cards whose endpoint is on another host, subdomain, scheme or port, one on an origin you
/// listed, and a card answered with a redirect, when connectA2a connects and a run calls the tool,
/// then the unlisted origins are refused with LugosConfigError naming them and nothing is sent
/// there, the message goes to the listed origin, and no redirect is followed
#[test]
fn origins() {
    let elsewhere = [
        ("http://weather.test", "http://elsewhere.test/a2a", "http://elsewhere.test"),
        // A subdomain is another origin too.
        ("http://weather.test", "http://api.weather.test/a2a", "http://api.weather.test"),
        ("https://weather.test", "http://weather.test/a2a", "http://weather.test"),
        ("http://weather.test", "http://weather.test:8080/a2a", "http://weather.test:8080"),
    ];
    for (url, endpoint, refused) in elsewhere {
        let remote = Serving::new(card_at(endpoint));
        let options: A2aOptions = A2aOptions::new(url, remote.clone());
        let error =
            block_on(connect_a2a(options)).err().unwrap_or_else(|| panic!("{endpoint} connected"));
        assert_eq!(error.name(), "LugosConfigError", "{endpoint}");
        assert!(error.to_string().contains(refused), "{endpoint}: {error}");
        let origins: Vec<String> = remote.requests().iter().map(|(_, sent)| origin(sent)).collect();
        assert_eq!(origins, [origin(url)], "{endpoint}");
    }

    // An origin you list in origins is allowed, and the message goes there.
    let remote = Serving::new(card_at("https://api.weather.test/a2a"));
    let mut options: A2aOptions = A2aOptions::new("https://weather.test", remote.clone());
    options.origins = vec!["https://api.weather.test".to_owned()];
    let connection = block_on(connect_a2a(options)).expect("connected");
    let scripted = scripted_agent(
        vec![connection.tool.clone()],
        vec![call_turn("weather", json!("Lyon?")), text_turn("Sunny.")],
    );
    assert_eq!(run(&scripted.agent, "Weather in Lyon?").stop_reason, Some(StopReason::End));

    let sent: Vec<String> =
        remote.requests().iter().map(|(method, url)| format!("{method} {url}")).collect();
    assert_eq!(
        sent,
        [
            "GET https://weather.test/.well-known/agent-card.json",
            "POST https://api.weather.test/a2a"
        ]
    );
    // The reference asserts each request's redirect: 'error'. An HttpTransport has no redirect
    // mode: lugos refuses any 3xx it is answered with instead (D-50), as below.

    // A card answered with a redirect: refused, and the redirect is not followed.
    let redirecting = Arc::new(Redirecting::default());
    let options: A2aOptions = A2aOptions::new("http://weather.test", redirecting.clone());
    let error = block_on(connect_a2a(options)).err().expect("refused");
    assert_eq!(error.code(), "a2a_unavailable");
    assert_eq!(
        *redirecting.requests.lock().expect("unpoisoned"),
        ["http://weather.test/.well-known/agent-card.json"]
    );
}
