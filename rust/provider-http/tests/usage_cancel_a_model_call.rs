// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/cancel-a-model-call.test.ts
//!
//! User task: stop a model call when the user leaves or a deadline passes. In Rust a model call
//! is stopped by dropping its stream, whether it is streaming, waiting before a retry, or not yet
//! sent: nothing more is sent or yielded (divergence D-3: there is no signal reason to reject
//! with). Through an agent, the run's signal ends the run with stop reason `aborted`.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentOptions, BoxError, Budget, ModelStreamPart, RunOptions, StopReason,
    define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use support::{Answer, ask, json_parts, parts, provider_with, reply, response_of};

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

/// A wait that never ends by itself: it records its length in `inner`, runs `on_sleep`, and
/// stays pending until the model call is dropped.
#[derive(Clone)]
struct Waiting {
    inner: Endpoint,
    on_sleep: Arc<dyn Fn() + Send + Sync>,
}

impl HttpTransport for Waiting {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.inner.send(request)
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        drop(self.inner.sleep(ms));
        (self.on_sleep)();
        future::pending().boxed()
    }
}

/// A reply in three text deltas, then `[DONE]`.
fn hello() -> Answer {
    let delta = |text: &str| {
        format!(
            "data: {}\n\n",
            json!({ "choices": [{ "index": 0, "delta": { "content": text } }] })
        )
    };
    let body = format!("{}{}{}data: [DONE]\n\n", delta("Hello"), delta(", world"), delta("."));
    reply(200, &[("content-type", "text/event-stream")], &body)
}

fn provider(transport: Arc<dyn HttpTransport>) -> HttpProvider {
    provider_with(transport, |config: &mut HttpProviderConfig| {
        config.base_url = BASE_URL.to_owned();
    })
}

/// given a model call streaming, not yet started, waiting before a retry with the default sleep,
/// or run by an agent, when the signal aborts, then the model call rejects with the reason at
/// once, sends and yields nothing more, and the agent run ends with stop reason aborted
#[test]
fn a_dropped_model_call_ends_at_once() {
    // Mid-stream: dropping the stream after the first text delta ends the model call.
    let endpoint = Endpoint::new(|_, _| hello());
    let model =
        provider(Arc::new(endpoint.clone())).chat("m", ModelOptions::default()).expect("a model");
    let mut stream = model.stream(ask("Say hello."));
    let first = block_on(stream.next()).expect("a first part");
    drop(stream);
    assert_eq!(json_parts(&[first]), [json!({ "type": "text-delta", "delta": "Hello" })]);
    assert_eq!(endpoint.requests().len(), 1);

    // Before it starts: a stream dropped before it is polled sends nothing.
    let counting = Endpoint::new(|_, _| hello());
    let unpolled = provider(Arc::new(counting.clone()))
        .chat("m", ModelOptions::default())
        .expect("a model")
        .stream(ask("Say hello."));
    drop(unpolled);
    assert_eq!(counting.requests().len(), 0);

    // During the wait before a retry: Retry-After 30 s, a wait that only the drop cuts.
    let busy_once = Endpoint::new(|_, index| {
        if index == 0 { reply(503, &[("retry-after", "30")], "busy") } else { hello() }
    });
    let waiting = Waiting { inner: busy_once.clone(), on_sleep: Arc::new(|| {}) };
    let model = provider(Arc::new(waiting)).chat("m", ModelOptions::default()).expect("a model");
    let mut stream = model.stream(ask("Say hello."));
    let polled = block_on(future::poll_fn(|context| Poll::Ready(stream.poll_next_unpin(context))));
    assert!(polled.is_pending(), "{polled:?}");
    assert_eq!(busy_once.sleeps(), vec![30_000]);
    drop(stream);
    assert_eq!(busy_once.requests().len(), 1);

    // A wait that ends (Retry-After 0) retries and streams the reply.
    let busy_briefly = Endpoint::new(|_, index| {
        if index == 0 { reply(503, &[("retry-after", "0")], "busy") } else { hello() }
    });
    let model = provider(Arc::new(busy_briefly.clone()))
        .chat("m", ModelOptions::default())
        .expect("a model");
    let retried: Vec<ModelStreamPart> = parts(&*model, ask("Say hello."));
    assert_eq!(busy_briefly.requests().len(), 2);
    assert_eq!(busy_briefly.sleeps(), vec![0]);
    assert!(matches!(retried.last(), Some(ModelStreamPart::Finish { .. })), "{retried:?}");

    // Through an agent: the run's signal ends the run with stop reason aborted.
    let down = Endpoint::new(|_, _| reply(503, &[("retry-after", "30")], "busy"));
    let run = AbortController::new();
    let aborting = run.clone();
    let waiting = Waiting { inner: down, on_sleep: Arc::new(move || aborting.abort()) };
    let model = provider(Arc::new(waiting)).chat("m", ModelOptions::default()).expect("a model");
    let mut options = AgentOptions::<()>::default();
    options.name = "assistant".to_owned();
    let agent = define_agent(model, Budget::new(2), options).expect("an agent");
    let mut run_options = RunOptions::default();
    run_options.signal = Some(run.signal());
    let result = block_on(agent.run("Say hello.", run_options).expect("the run starts").result());
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
}
