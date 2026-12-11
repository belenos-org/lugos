// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The reference's A2A exchanges, replayed (ADR 0027; FR-RPP9). `conformance/fixtures/a2a/exchanges/`
//! holds what the reference sent and received against the official JS server (a direct message,
//! completed, failed and rejected tasks, an `INPUT_REQUIRED` task resumed once) and against the ACTS
//! `CLIENT-PARSE` golden payloads. Rust connects through a transport that answers each request with
//! the recorded answer, the only transport there is: its requests must equal the reference's
//! (method, URL, headers, body as canonical JSON), and each run must give the reference's tool
//! results and questions.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport, RunResult};
use lugos_testing::canonical;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use support::{from_json, respond, resume_approved, run, scripted_agent, tool_results_in};

fn exchanges_folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/a2a/exchanges")
}

/// `request` in the fixtures' form: headers by lower-case name, sorted, body canonical.
fn sent(request: &HttpRequest) -> Value {
    let mut headers: Vec<(String, String)> = request
        .headers
        .iter()
        .map(|(name, value)| (name.to_ascii_lowercase(), value.clone()))
        .collect();
    headers.sort();
    let body = if request.body.is_empty() {
        Value::Null
    } else {
        let parsed: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        Value::String(canonical(&parsed))
    };
    let headers: Vec<Value> =
        headers.into_iter().map(|(name, value)| json!([name, value])).collect();
    json!({ "method": request.method, "url": request.url, "headers": headers, "body": body })
}

/// An `HttpTransport` answering each request with the next recorded answer.
struct Replay {
    answers: Vec<Value>,
    requests: Mutex<Vec<HttpRequest>>,
}

impl HttpTransport for Replay {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        let Some(answer) = self.answers.get(requests.len()).cloned() else {
            let error: BoxError =
                format!("request {} was not recorded: {}", requests.len() + 1, request.url).into();
            return future::ready(Err(error)).boxed();
        };
        requests.push(request);
        let status =
            u16::try_from(answer["status"].as_u64().unwrap_or_default()).unwrap_or_default();
        let content_type = answer["contentType"].as_str().unwrap_or("application/json");
        let response = respond(status, answer["body"].as_str().unwrap_or_default(), content_type);
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// A run as the fixtures summarise it.
fn summary(result: &RunResult, results: Vec<Value>) -> Value {
    let approvals = result.state.as_ref().map(|state| state.approvals.clone()).unwrap_or_default();
    let asked: Vec<String> = approvals
        .iter()
        .map(|request| request.elicitation.as_ref().map(|e| e.message.clone()).unwrap_or_default())
        .collect();
    json!({ "stopReason": result.stop_reason, "toolResults": results, "asked": asked })
}

/// FR-RPP9: given the eleven A2A exchanges recorded from the official JS server and the ACTS
/// CLIENT-PARSE payloads, replayed through a replaying HttpTransport, when connect_a2a connects and
/// the runs call the tool, then the card, SendMessage bodies and headers equal the reference's,
/// each reply gives the reference's tool result or interrupt, and nothing leaves but through the
/// transport
#[test]
fn replays_every_exchange() {
    let mut cases: Vec<PathBuf> = std::fs::read_dir(exchanges_folder())
        .expect("the exchanges")
        .map(|entry| entry.expect("an entry").path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "json"))
        .collect();
    cases.sort();
    assert_eq!(cases.len(), 11);
    for path in cases {
        let name = path.display().to_string();
        let fixture: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("JSON");
        let exchanges = fixture["exchanges"].as_array().cloned().unwrap_or_default();
        let answers = exchanges.iter().map(|exchange| exchange["response"].clone()).collect();
        let transport = Arc::new(Replay { answers, requests: Mutex::default() });
        let fixed: Vec<(String, String)> = fixture["headers"]
            .as_object()
            .map(|headers| {
                headers
                    .iter()
                    .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        let mut options =
            A2aOptions::new(fixture["url"].as_str().unwrap_or_default(), transport.clone());
        options.headers = Some(Arc::new(move || fixed.clone()));
        options.name = Some("weather".to_owned());
        let tool = block_on(connect_a2a(options)).expect("connected").tool;
        let mut spec = serde_json::to_value(tool.spec()).expect("JSON");
        spec["effect"] = serde_json::to_value(tool.effect()).expect("JSON");
        assert_eq!(spec, fixture["tool"], "{name}");

        let scripted = scripted_agent(vec![tool], from_json(fixture["script"].clone()));
        let mut result = run(&scripted.agent, "Ask the remote agent.");
        let mut runs = vec![summary(&result, tool_results_in(&scripted.model, 1))];
        for answer in fixture["answer"].as_array().cloned().unwrap_or_default() {
            let state =
                result.state.clone().unwrap_or_else(|| panic!("{name}: the run did not interrupt"));
            result = resume_approved(&scripted.agent, &state, answer);
            runs.push(summary(&result, tool_results_in(&scripted.model, runs.len())));
        }
        assert_eq!(Value::Array(runs), fixture["runs"], "{name}");
        let requests: Vec<Value> =
            transport.requests.lock().expect("unpoisoned").iter().map(sent).collect();
        let recorded: Vec<Value> =
            exchanges.iter().map(|exchange| exchange["request"].clone()).collect();
        assert_eq!(requests, recorded, "{name}");
    }
}
