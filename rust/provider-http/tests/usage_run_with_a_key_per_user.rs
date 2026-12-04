// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/run-with-a-key-per-user.test.ts
//!
//! User task: let each end user bring their own key, or tell the endpoint which end user a model
//! call is for, in a shared agent. Build a model for the run with the same model id and that
//! user's credentials or body fields, and pass it as `RunOptions::model`: they live only in your
//! closure and never reach events, results or run state.

mod support;

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, ErrorCode, RunHandle, RunOptions, RunResult,
    define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions, Supplied, resolvable,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{Answer, body_of, header_of, provider_with, reply, response_of};

const BASE_URL: &str = "https://inference.example.com/v1";

/// How an endpoint answers a request, given its index among the requests sent.
type Answering = dyn Fn(&HttpRequest, usize) -> Answer + Send + Sync;

/// An endpoint that answers through `answer` and records the requests and the waits.
#[derive(Clone)]
struct Endpoint {
    log: Arc<Mutex<(Vec<HttpRequest>, Vec<u64>)>>,
    answer: Arc<Answering>,
}

impl Endpoint {
    fn new(answer: impl Fn(&HttpRequest, usize) -> Answer + Send + Sync + 'static) -> Self {
        Self { log: Arc::default(), answer: Arc::new(answer) }
    }

    fn requests(&self) -> Vec<HttpRequest> {
        self.log.lock().expect("unpoisoned").0.clone()
    }

    #[allow(dead_code)]
    fn sleeps(&self) -> Vec<u64> {
        self.log.lock().expect("unpoisoned").1.clone()
    }
}

impl HttpTransport for Endpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let index = {
            let mut log = self.log.lock().expect("unpoisoned");
            log.0.push(request.clone());
            log.0.len() - 1
        };
        let answer = (self.answer)(&request, index);
        async move {
            match answer {
                Answer::Reply { status, headers, chunks } => {
                    Ok(response_of(status, headers, chunks))
                }
                Answer::Fail(message) => Err(message.into()),
            }
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.log.lock().expect("unpoisoned").1.push(ms);
        async {}.boxed()
    }
}

/// A 200 streaming `events` as server-sent events.
#[allow(dead_code)]
fn sse(events: &[Value]) -> Answer {
    let body: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    reply(200, &[("content-type", "text/event-stream")], &body)
}

/// The object of a JSON value.
#[allow(dead_code)]
fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

/// An endpoint that answers "Done." to every request and records each one.
fn endpoint() -> Endpoint {
    Endpoint::new(|_, _| {
        let done = json!({ "choices": [{ "index": 0, "delta": { "content": "Done." }, "finish_reason": "stop" }] });
        reply(
            200,
            &[("content-type", "text/event-stream")],
            &format!("data: {done}\n\ndata: [DONE]\n\n"),
        )
    })
}

fn provider(endpoint: &Endpoint, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn agent_options(name: &str) -> AgentOptions {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options
}

fn with_model(model: Arc<dyn lugos_core::ModelPort>) -> RunOptions {
    let mut options = RunOptions::default();
    options.model = Some(model);
    options
}

/// Every event of a run, and its result.
async fn finished(run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events: Vec<AgentEvent> = run.collect().await;
    let result = RunResult::from_events(&events);
    (events, result)
}

/// given one agent and two concurrent runs with per-run models carrying each user’s key, when
/// both run, then each request carries its user’s key over the application key, and no key
/// appears in any event or result
#[test]
fn a_key_per_user() {
    // Your per-user store. Fake values: the test checks they never leak.
    let keys: Arc<HashMap<&str, &str>> = Arc::new(
        [("user-1", "sentinel-key-of-user-1"), ("user-2", "sentinel-key-of-user-2")].into(),
    );
    let endpoint = endpoint();
    let provider = provider(&endpoint, |config| {
        config.api_key = Some(resolvable(|| async { Ok("application-key".to_owned()) }));
    });
    let agent = define_agent(
        provider.chat("support-model", ModelOptions::default()).expect("a model"),
        Budget::new(2),
        agent_options("assistant"),
    )
    .expect("an agent");
    let for_user = |user: &'static str, question: &str| {
        let keys = keys.clone();
        let mut options = ModelOptions::default();
        options.api_key = Some(resolvable(move || {
            let key = keys.get(user).copied().unwrap_or_default().to_owned();
            async move { Ok(key) }
        }));
        let model = provider.chat("support-model", options).expect("a model");
        agent.run(question, with_model(model)).expect("the run starts")
    };

    let first = for_user("user-1", "First question");
    let second = for_user("user-2", "Second question");
    let ((first_events, first_result), (second_events, second_result)) =
        block_on(futures::future::join(finished(first), finished(second)));

    assert_eq!(
        [first_result.output.clone(), second_result.output.clone()],
        [Some(json!("Done.")), Some(json!("Done."))]
    );
    let key_for = |question: &str| -> Vec<Option<String>> {
        let requests = endpoint.requests();
        let asked = requests
            .iter()
            .filter(|request| String::from_utf8_lossy(&request.body).contains(question));
        asked.map(|request| header_of(request, "authorization")).collect()
    };
    assert_eq!(key_for("First question"), [Some("Bearer sentinel-key-of-user-1".to_owned())]);
    assert_eq!(key_for("Second question"), [Some("Bearer sentinel-key-of-user-2".to_owned())]);
    let everything = json!([first_events, second_events, first_result, second_result]).to_string();
    assert!(!everything.contains("sentinel"));
}

/// given a per-run model whose headers and body carry the user’s hashed id, when the run makes
/// its model call, then the provider’s body fields are kept, the run’s own win, and the next run
/// carries its own id only
#[test]
fn identity_per_run() {
    let endpoint = endpoint();
    let provider = provider(&endpoint, |config| {
        config.body = Some(Supplied::Value(object(
            json!({ "metadata": { "app": "support-desk" }, "safety_identifier": "application" }),
        )));
    });
    let agent = define_agent(
        provider.chat("m", ModelOptions::default()).expect("a model"),
        Budget::new(2),
        agent_options("desk"),
    )
    .expect("an agent");
    let hash_of = |user: &str| format!("hash-of-{user}");
    let identity_of = |user: &str| {
        let hash = hash_of(user);
        let mut options = ModelOptions::default();
        options.headers = Some(Supplied::Value(vec![("x-end-user".to_owned(), hash.clone())]));
        options.body = Some(Supplied::Resolve(resolvable(move || {
            let hash = hash.clone();
            async move { Ok(object(json!({ "safety_identifier": hash }))) }
        })));
        options
    };

    for user in ["user-1", "user-2"] {
        let model = provider.chat("m", identity_of(user)).expect("a model");
        block_on(agent.run("Hi", with_model(model)).expect("the run starts").result());
    }

    let requests = endpoint.requests();
    let tenants: Vec<Option<String>> =
        requests.iter().map(|request| header_of(request, "x-end-user")).collect();
    assert_eq!(tenants, [Some(hash_of("user-1")), Some(hash_of("user-2"))]);
    let bodies: Vec<(Value, Value)> = requests
        .iter()
        .map(body_of)
        .map(|body| (body["metadata"].clone(), body["safety_identifier"].clone()))
        .collect();
    assert_eq!(
        bodies,
        [
            (json!({ "app": "support-desk" }), json!("hash-of-user-1")),
            (json!({ "app": "support-desk" }), json!("hash-of-user-2")),
        ]
    );
}

/// given a per-run model with another id than the agent’s, when the run starts, then it throws
/// LugosConfigError
#[test]
fn per_run_model_with_another_id() {
    let endpoint = endpoint();
    let provider = provider(&endpoint, |_| {});
    let agent = define_agent(
        provider.chat("support-model", ModelOptions::default()).expect("a model"),
        Budget::new(2),
        agent_options("assistant"),
    )
    .expect("an agent");
    let other =
        provider_with(Arc::new(endpoint.clone()), |config| config.name = "other".to_owned());

    let model = other.chat("support-model", ModelOptions::default()).expect("a model");
    let refused = agent.run("Hi", with_model(model)).err().expect("another model id is refused");
    assert_eq!(refused.code, ErrorCode::ConfigInvalid);
}
