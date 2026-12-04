// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/auth.test.ts
//!
//! FR-AU1 to FR-AU5: authentication modes (ADR 0005) over hand-written cassettes, read in place.
//! A credential is resolved at every attempt; a Rust model call is aborted by dropping its stream
//! (divergence D-3), so FR-AU4 checks the run's abort and not a rejection with a signal's reason.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, Effect,
    ErrorCode, ModelPort, ModelRequest, ModelStreamPart, RunHandle, RunOptions, RunResult,
    SerializedRunState, StopReason, Tool, ToolContext, ToolOutput, ToolSpec, Usage, define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, ModelOptions, ProviderErrorCode, Resolvable, Supplied,
    http_provider, resolvable,
};
use lugos_testing::{fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{BASE_URL, Replay, Scripted, body_of, header_of, parts, provider_error};

const MODEL_ID: &str = "mistral-small-3.2-24b-instruct-2506";

/// A provider over `transport` with a jitter of 0.5; `edit` sets the rest.
fn setup(
    transport: Arc<dyn lugos_provider_http::HttpTransport>,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> HttpProvider {
    let mut config = HttpProviderConfig::new(BASE_URL, transport);
    config.random = Some(Arc::new(|| 0.5));
    edit(&mut config);
    http_provider(config).expect("a valid configuration")
}

/// Gives way once, so that the key is awaited.
async fn yield_once() {
    let mut yielded = false;
    future::poll_fn(|context| {
        if yielded {
            std::task::Poll::Ready(())
        } else {
            yielded = true;
            context.waker().wake_by_ref();
            std::task::Poll::Pending
        }
    })
    .await;
}

fn key(value: &'static str) -> Resolvable<String> {
    resolvable(move || async move { Ok(value.to_owned()) })
}

/// A system message, then a user one.
fn text_request() -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "system", "content": "You are terse." },
        { "role": "user", "content": [{ "type": "text", "text": "Say hello." }] }
    ]))
    .expect("messages");
    request
}

fn text_of(parts: &[ModelStreamPart]) -> String {
    parts
        .iter()
        .map(|part| match part {
            ModelStreamPart::TextDelta { delta } => delta.as_str(),
            _ => "",
        })
        .collect()
}

fn authorization_of(replay: &Replay) -> Vec<Option<String>> {
    replay.requests().iter().map(|request| header_of(request, "authorization")).collect()
}

fn bearer(key: &str) -> Option<String> {
    Some(format!("Bearer {key}"))
}

fn chat(provider: &HttpProvider, options: ModelOptions) -> Arc<dyn ModelPort> {
    provider.chat(MODEL_ID, options).expect("a model")
}

fn events_of(run: RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

/// FR-AU1: given an apiKey returning k1 then k2, and a 503 then a 200, when one model call runs,
/// then the two attempts carry Bearer k1 and Bearer k2 and an asynchronous apiKey is awaited
#[test]
fn key_read_at_each_attempt() {
    let keys = Arc::new(Mutex::new(vec!["k1", "k2"]));
    let replay = Replay::new("auth-retry-503");
    let provider = setup(Arc::new(replay.clone()), |config| {
        config.api_key = Some(resolvable(move || {
            let keys = Arc::clone(&keys);
            async move {
                yield_once().await;
                let mut keys = keys.lock().expect("unpoisoned");
                Ok(if keys.is_empty() { "none".to_owned() } else { keys.remove(0).to_owned() })
            }
        }));
    });
    let parts = parts(chat(&provider, ModelOptions::default()).as_ref(), text_request());

    assert_eq!(authorization_of(&replay), vec![bearer("k1"), bearer("k2")]);
    assert_eq!(replay.sleeps().len(), 1);
    assert_eq!(text_of(&parts), "Hello, world.");
}

/// FR-AU2: given no apiKey and no authorization header, when a model call runs, then the request
/// has no authorization header
#[test]
fn no_key_no_authorization() {
    let replay = Replay::new("chat-text-final-usage");
    assert!(http_provider(HttpProviderConfig::new(BASE_URL, Arc::new(replay.clone()))).is_ok());
    let provider = setup(Arc::new(replay.clone()), |config| {
        config.headers = Some(Supplied::Value(vec![("x-tenant".to_owned(), "t1".to_owned())]));
    });
    let parts = parts(chat(&provider, ModelOptions::default()).as_ref(), text_request());

    let sent = replay.requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(header_of(&sent[0], "authorization"), None);
    assert_eq!(header_of(&sent[0], "x-tenant").as_deref(), Some("t1"));
    assert_eq!(text_of(&parts), "Hello, world.");
}

/// FR-AU3: given headers: async () => ({ 'api-key': 'h' }) and no apiKey, a per-model apiKey
/// override, and headers Authorization and content-type set by the caller in different cases, when
/// model calls run, then the first carries api-key: h and no authorization, the override's key is
/// used for its model only, the later source wins case-insensitively and content-type stays the
/// adapter's
#[test]
fn header_schemes_and_precedence() {
    // A per-model key, for its model only; one cassette per model call behind one transport.
    let replays: Vec<Replay> = (0..3).map(|_| Replay::new("chat-text-final-usage")).collect();
    let next = Arc::new(Mutex::new(0usize));
    let routed = {
        let replays = replays.clone();
        Arc::new(RoutedReplay { replays, next })
    };
    let application = setup(routed, |config| config.api_key = Some(key("app")));
    let plain = chat(&application, ModelOptions::default());
    let mut mine = ModelOptions::default();
    mine.api_key = Some(key("mine"));
    let overridden = chat(&application, mine);
    parts(plain.as_ref(), text_request());
    parts(overridden.as_ref(), text_request());
    parts(plain.as_ref(), text_request());
    let authorizations: Vec<Option<String>> = replays.iter().flat_map(authorization_of).collect();
    assert_eq!(authorizations, vec![bearer("app"), bearer("mine"), bearer("app")]);

    // Another header scheme, resolved per attempt.
    let scheme = Replay::new("chat-text-final-usage");
    let keyed = setup(Arc::new(scheme.clone()), |config| {
        config.headers = Some(Supplied::Resolve(resolvable(|| async {
            Ok(vec![("api-key".to_owned(), "h".to_owned())])
        })));
    });
    parts(chat(&keyed, ModelOptions::default()).as_ref(), text_request());
    let sent = scheme.requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(header_of(&sent[0], "api-key").as_deref(), Some("h"));
    assert_eq!(header_of(&sent[0], "authorization"), None);

    // Precedence: provider apiKey, provider headers, model apiKey, model headers; later wins.
    let mut model_key = ModelOptions::default();
    model_key.api_key = Some(key("model"));
    let mut model_headers = model_key.clone();
    model_headers.headers =
        Some(Supplied::Value(vec![("AUTHORIZATION".to_owned(), "Token model".to_owned())]));
    let ladder = [
        (ModelOptions::default(), "Token provider"),
        (model_key, "Bearer model"),
        (model_headers, "Token model"),
    ];
    for (overrides, expected) in ladder {
        let replay = Replay::new("chat-text-final-usage");
        let provider = setup(Arc::new(replay.clone()), |config| {
            config.api_key = Some(key("provider"));
            config.headers = Some(Supplied::Resolve(resolvable(|| async {
                Ok(vec![
                    ("Authorization".to_owned(), "Token provider".to_owned()),
                    ("Content-Type".to_owned(), "text/plain".to_owned()),
                ])
            })));
        });
        parts(chat(&provider, overrides).as_ref(), text_request());
        assert_eq!(authorization_of(&replay), vec![Some(expected.to_owned())]);
        let sent = replay.requests();
        assert_eq!(header_of(&sent[0], "content-type").as_deref(), Some("application/json"));
    }
}

/// The next replay of `replays` for each request, as the reference's routing fetch.
struct RoutedReplay {
    replays: Vec<Replay>,
    next: Arc<Mutex<usize>>,
}

impl lugos_provider_http::HttpTransport for RoutedReplay {
    fn send(
        &self,
        request: lugos_provider_http::HttpRequest,
    ) -> BoxFuture<'static, Result<lugos_provider_http::HttpResponse, BoxError>> {
        let mut next = self.next.lock().expect("unpoisoned");
        let replay = self.replays.get(*next).cloned();
        *next += 1;
        match replay {
            Some(replay) => replay.send(request),
            None => future::ready(Err("an unexpected model call was sent".into())).boxed(),
        }
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// FR-AU4: given an apiKey that throws, rejects or returns an empty string, with maxRetries 2, and
/// an abort while an async apiKey is pending, when a run starts, then there are 0 fetches and 0
/// sleeps, the run ends with run.error carrying code credentials_unavailable and no usage charged,
/// and the abort ends the run with aborted at once
#[test]
fn unavailable_credentials() {
    let failing: Vec<Resolvable<String>> = vec![
        Arc::new(|| future::ready(Err::<String, BoxError>("vault sealed".into())).boxed()),
        resolvable(|| async {
            yield_once().await;
            Err::<String, BoxError>("token endpoint down".into())
        }),
        key(""),
    ];
    for api_key in failing {
        let replay = Replay::new("chat-text-final-usage");
        let provider = setup(Arc::new(replay.clone()), |config| {
            config.api_key = Some(api_key);
            config.max_retries = 2;
        });
        let mut budget = Budget::new(2);
        budget.max_output_tokens = Some(100);
        let mut options = AgentOptions::<()>::default();
        options.name = "a".to_owned();
        let agent = define_agent(chat(&provider, ModelOptions::default()), budget, options)
            .expect("an agent");
        let events = events_of(agent.run("Say hello.", RunOptions::default()).expect("a run"));
        let result = RunResult::from_events(&events);

        assert_eq!(replay.requests().len(), 0);
        assert_eq!(replay.sleeps(), Vec::<u64>::new());
        let last = serde_json::to_value(events.last()).expect("JSON");
        assert_eq!(last["type"], json!("run.error"));
        assert_eq!(last["error"]["code"], json!("credentials_unavailable"));
        assert!(!events.iter().any(|event| matches!(event, AgentEvent::Usage { .. })));
        assert_eq!(result.usage, Usage::default());
    }

    // The provider says so directly: an error part with a non-retryable error, never sent.
    let provider = setup(Arc::new(Scripted::new(Vec::new())), |config| {
        config.api_key = Some(key(""));
    });
    let parts = parts(chat(&provider, ModelOptions::default()).as_ref(), text_request());
    let part = parts.first().expect("an error part");
    assert!(matches!(part, ModelStreamPart::Error { request_sent: Some(false), .. }), "{part:?}");
    let error = provider_error(part);
    assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
    assert!(!error.retryable);

    // An abort while the key is being fetched ends the run at once. (The model call's own
    // rejection with the signal's reason has no Rust counterpart: divergence D-3.)
    let pending = Replay::new("chat-text-final-usage");
    let stop = AbortController::new();
    let aborting = stop.clone();
    let provider = setup(Arc::new(pending.clone()), |config| {
        config.api_key = Some(resolvable(move || {
            aborting.abort();
            future::pending::<Result<String, BoxError>>()
        }));
    });
    let mut options = AgentOptions::<()>::default();
    options.name = "a".to_owned();
    let agent = define_agent(chat(&provider, ModelOptions::default()), Budget::new(2), options)
        .expect("an agent");
    let mut run = RunOptions::default();
    run.signal = Some(stop.signal());
    let events = events_of(agent.run("Say hello.", run).expect("a run"));
    assert_eq!(RunResult::from_events(&events).stop_reason, Some(StopReason::Aborted));
    assert_eq!(pending.requests().len(), 0);
}

/// A tool that sends a message, once approved.
struct SendTool;

impl Tool for SendTool {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": "send",
            "description": "Sends a message.",
            "inputSchema": { "type": "object" }
        }))
        .expect("a spec")
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    fn needs_approval<'a>(
        &'a self,
        _input: &'a Value,
        _ctx: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(json!("sent")))).boxed()
    }
}

/// The roles of the messages a chat request sends.
fn roles(body: &Value) -> Vec<String> {
    let messages = body["messages"].as_array().cloned().unwrap_or_default();
    messages.iter().map(|message| message["role"].as_str().unwrap_or("").to_owned()).collect()
}

/// FR-AU5: given one agent and two concurrent runs with per-run models keyed by two sentinels,
/// when both finish and one is interrupted and resumed with a third key, then each request carries
/// its own key, no sentinel appears in any event, RunResult or serialized state, and a per-run
/// model with another id throws LugosConfigError
#[test]
fn per_run_keys() {
    let (alpha, beta, gamma) = ("sentinel-alpha-key", "sentinel-beta-key", "sentinel-gamma-key");
    let replay = Replay::new("auth-per-run");
    let provider = setup(Arc::new(replay.clone()), |config| {
        config.api_key = Some(key("application-key"));
    });
    let mut options = AgentOptions::<()>::default();
    options.name = "mailer".to_owned();
    options.tools = vec![Arc::new(SendTool)];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(chat(&provider, ModelOptions::default()), Budget::new(3), options)
        .expect("an agent");
    let personal = |value: &'static str| {
        let mut run = RunOptions::default();
        let mut own = ModelOptions::default();
        own.api_key = Some(key(value));
        run.model = Some(chat(&provider, own));
        run
    };

    let plain = agent.run("Say hello.", personal(alpha)).expect("a run");
    let mail = agent.run("Send it.", personal(beta)).expect("a run");
    let (plain_events, mail_events) =
        block_on(futures::future::join(plain.collect::<Vec<_>>(), mail.collect::<Vec<_>>()));
    let plain_result = RunResult::from_events(&plain_events);
    let paused = RunResult::from_events(&mail_events);
    assert_eq!(plain_result.stop_reason, Some(StopReason::End));
    assert_eq!(plain_result.output, Some(json!("Hello, world.")));
    let state: SerializedRunState = paused.state.clone().expect("the run was interrupted");
    let approvals: Approvals = state
        .approvals
        .iter()
        .map(|request| {
            let answer = ApprovalAnswer::Approved { input: None, content: None };
            (request.request_id.clone(), answer)
        })
        .collect();
    let resumed_events =
        events_of(agent.resume(&state, approvals, personal(gamma)).expect("a resume"));
    let resumed_result = RunResult::from_events(&resumed_events);
    assert_eq!(resumed_result.stop_reason, Some(StopReason::End));
    assert_eq!(resumed_result.output, Some(json!("Sent.")));

    // Requests told apart by their body: the plain run, the mail run before and after resume.
    let sent = replay.requests();
    assert_eq!(sent.len(), 3);
    let key_of = |question: &str, tool: bool| -> Vec<Option<String>> {
        sent.iter()
            .filter(|request| {
                let body = body_of(request);
                body.to_string().contains(question)
                    && roles(&body).contains(&"tool".to_owned()) == tool
            })
            .map(|request| header_of(request, "authorization"))
            .collect()
    };
    assert_eq!(key_of("Say hello.", false), vec![bearer(alpha)]);
    assert_eq!(key_of("Send it.", false), vec![bearer(beta)]);
    assert_eq!(key_of("Send it.", true), vec![bearer(gamma)]);

    let serialized = json!([
        plain_events,
        mail_events,
        resumed_events,
        plain_result,
        paused,
        resumed_result,
        state
    ])
    .to_string();
    for sentinel in [alpha, beta, gamma] {
        assert!(!serialized.contains(sentinel), "{sentinel}");
    }

    let mut other = HttpProviderConfig::new(BASE_URL, Arc::new(Scripted::new(Vec::new())));
    other.api_key = Some(key(gamma));
    other.name = "other".to_owned();
    let mut run = RunOptions::default();
    run.model = Some(chat(&http_provider(other).expect("a provider"), ModelOptions::default()));
    let error = agent.run("Say hello.", run).err().expect("another id is refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
}
