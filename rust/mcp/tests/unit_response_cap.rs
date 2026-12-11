// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! services-rs-01 of the 11 December review: `lugos-mcp` reads each response whole and sets no
//! size cap of its own (ADR 0010, section 2); the README tells the caller to cap responses in the
//! `HttpTransport` it passes. This checks that recipe: a transport whose body fails past its cap
//! keeps a large tool result out of the next model call, which gets a short `tool_failed` instead.

mod support;

use futures::future::{BoxFuture, FutureExt, TryFutureExt};
use futures::stream::StreamExt;
use lugos_core::{BoxError, HttpBody, HttpRequest, HttpResponse, HttpTransport, RunOptions};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    McpServer, call_turn, events, scripted_agent, text_result, text_turn, tool, tool_results_in,
};

const URL: &str = "http://library.test/mcp";
const CAP: usize = 64 * 1024;

/// The caller's transport: `inner`, whose response bodies fail once they pass `cap` bytes.
struct Capped {
    inner: Arc<McpServer>,
    cap: usize,
}

/// `body`, ending with an error once more than `cap` bytes came through.
fn capped(body: HttpBody, cap: usize) -> HttpBody {
    let mut read = 0;
    body.map(move |chunk| {
        let bytes = chunk?;
        read += bytes.len();
        if read > cap {
            Err(BoxError::from(format!("response over {cap} bytes")))
        } else {
            Ok(bytes)
        }
    })
    .boxed()
}

impl HttpTransport for Capped {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let cap = self.cap;
        self.inner
            .send(request)
            .map_ok(move |response| HttpResponse { body: capped(response.body, cap), ..response })
            .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.inner.sleep(ms)
    }
}

/// The tool result the model receives when `read` answers a 1 MiB text through `transport`, and
/// the size of the model's second request.
fn read_through(
    transport: impl FnOnce(Arc<McpServer>) -> Arc<dyn HttpTransport>,
) -> (Value, usize) {
    let big = "a".repeat(1024 * 1024);
    let server = McpServer::new("library", vec![tool("read", None, json!({}))])
        .answering(move |_, _, _| Some(Ok(text_result(&big))));
    let options = McpOptions::new(URL, transport(Arc::new(server)));
    let connection = futures::executor::block_on(connect_mcp(options)).expect("connected");
    let script = vec![call_turn(&[("read", json!({}))]), text_turn("Too long.")];
    let (agent, model) = scripted_agent(&connection.tools, script, "cf-", "reader", 2);
    events(agent.run("Read it.", RunOptions::default()).expect("a run"));
    connection.close();
    let requests = model.requests();
    let size = serde_json::to_vec(&requests[1].messages).expect("JSON").len();
    let results = tool_results_in(requests.get(1));
    assert_eq!(results.len(), 1, "{results:?}");
    (results[0].clone(), size)
}

/// given a tool answering 1 MiB, when the caller's transport passes it whole, then the model's next
/// request carries it; when the transport caps bodies at 64 KiB, then the model receives a
/// tool_failed error and its next request stays under the cap
#[test]
fn a_transport_cap_bounds_what_reaches_the_model() {
    let (whole, size) = read_through(|server| server);
    assert_eq!(whole["kind"], json!("value"));
    assert!(size > 1024 * 1024, "{size}");

    let (failed, size) = read_through(|server| Arc::new(Capped { inner: server, cap: CAP }));
    let outcome = (failed["kind"].as_str(), failed["output"]["code"].as_str());
    assert_eq!(outcome, (Some("error"), Some("tool_failed")));
    assert!(size < CAP, "{size}");
}
