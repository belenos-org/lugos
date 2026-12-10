// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PMD8 (ADR 0026 §4): what the provider sends for images, files and tool content in the three
//! wire formats, against `conformance/fixtures/media/requests.json`, which the reference wrote
//! through a recording `fetch` and which is read in place. The fake transport answers with the
//! fixture's replies in order and records each request; the network is denied, and since Rust
//! lugos reaches it only through the caller's transport, the denial must see no attempt.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, Message, Middleware, ModelPort,
    ModelRequest, RunOptions, Tool, ToolContext, ToolOutput, ToolPart, ToolResultKind, ToolSpec,
    UserPart, define_agent, tool_content,
};
use lugos_provider_http::{HttpProvider, HttpRequest, MessagesOptions, resolvable};
use lugos_testing::{canonical, deny_network, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{BASE_URL, Scripted, body_of, json_parts, parts, provider_with, reply};

fn fixture() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/fixtures/media/requests.json");
    let text = std::fs::read_to_string(path).expect("the fixture");
    serde_json::from_str(&text).expect("JSON")
}

/// A provider as the fixture's, over a transport answering `replies` in order.
fn recording(fixture: &Value, replies: &[&str]) -> (HttpProvider, Scripted) {
    assert_eq!(fixture["provider"]["baseURL"], BASE_URL);
    let answers =
        replies.iter().map(|body| reply(200, &[("content-type", "text/event-stream")], body));
    let transport = Scripted::new(answers.collect());
    let retries = fixture["provider"]["maxRetries"].as_u64().expect("maxRetries");
    let provider = provider_with(Arc::new(transport.clone()), |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        config.max_retries = u32::try_from(retries).expect("a small number");
    });
    (provider, transport)
}

/// The fixture's model of `format`.
fn model_of(fixture: &Value, provider: &HttpProvider, format: &str) -> Arc<dyn ModelPort> {
    let options = &fixture["formats"][format];
    let model_id = options["model"].as_str().expect("a model");
    match format {
        "chat" => provider.chat(model_id, Default::default()),
        "responses" => provider.responses(model_id, Default::default()),
        _ => {
            let mut messages = MessagesOptions::default();
            messages.max_tokens = options["maxTokens"].as_u64().expect("maxTokens");
            provider.messages(model_id, messages)
        }
    }
    .expect("a model")
}

/// Each request the transport saw, as the fixture records it: its URL and its body.
fn sent_of(transport: &Scripted) -> Vec<String> {
    let sent = |request: &HttpRequest| json!({ "url": request.url, "body": body_of(request) });
    transport.requests().iter().map(|request| canonical(&sent(request))).collect()
}

fn canonical_each(values: &Value) -> Vec<String> {
    values.as_array().expect("a list").iter().map(canonical).collect()
}

/// The fixture's stub tool: each call id gives its tool content, any other call id throws; `ran`
/// counts the executions.
struct Stub {
    spec: Value,
    ran: Arc<AtomicUsize>,
}

impl Tool for Stub {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.spec["name"].as_str().unwrap_or_default().to_owned(),
            description: self.spec["description"].as_str().unwrap_or_default().to_owned(),
            input_schema: self.spec["inputSchema"].as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        serde_json::from_value(self.spec["effect"].clone()).expect("an effect")
    }

    fn execute(
        &self,
        _input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.ran.fetch_add(1, Ordering::SeqCst);
        // As the reference's stub: a call id with no outcome throws.
        let Some(call) = self.spec["calls"].get(&ctx.call_id).cloned() else {
            let thrown = format!("no outcome for call {}", ctx.call_id);
            return async move { Err(thrown.into()) }.boxed();
        };
        let content: Vec<UserPart> =
            serde_json::from_value(call["content"].clone()).expect("tool content");
        async move { Ok(tool_content(content, call["output"].clone())) }.boxed()
    }
}

/// The README's remedy: each tool content result sent as a value result, without its parts.
fn output_only() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(|_, mut request| {
        for message in request.messages.to_mut() {
            if let Message::Tool { content } = message {
                for part in content.iter_mut() {
                    let ToolPart::ToolResult(result) = part else { continue };
                    if result.kind == ToolResultKind::Content {
                        result.kind = ToolResultKind::Value;
                        result.content = None;
                    }
                }
            }
        }
        futures::future::ready(Ok(request)).boxed()
    }));
    middleware
}

/// FR-PMD8: given each format and input of media/requests.json, Chat with tool content and with a
/// PDF by URL, and the same Chat run with a prepare_model middleware replacing tool content by its
/// output, all under deny_network(), when the provider sends them over a fake HttpTransport, then
/// each body equals the reference's as canonical JSON, URLs verbatim; the Chat refusals yield one
/// error part mapping_unsupported, status 0, not retryable, request_sent false, and the transport
/// saw no request; in the run the tool ran once and the run ends run.error with that code and no
/// usage charged for it; with the middleware Chat sends; nothing but the transport is reached
#[test]
fn media_requests_equal_the_reference() {
    let fixture = fixture();
    let denial = deny_network();
    let calls = fixture["calls"].as_array().expect("calls");
    assert_eq!(calls.len(), 21);
    for call in calls {
        let (format, name) = (call["format"].as_str().expect("a format"), &call["name"]);
        let reply = fixture["replies"][format]["text"].as_str().expect("a reply");
        let (provider, transport) = recording(&fixture, &[reply]);
        let model = model_of(&fixture, &provider, format);
        let request: ModelRequest =
            serde_json::from_value(call["request"].clone()).expect("a model request");
        let streamed = json_parts(&parts(model.as_ref(), request));

        assert_eq!(sent_of(&transport), canonical_each(&call["sent"]), "{format} {name}");
        match call.get("refusal") {
            Some(refusal) => {
                let refusals: Vec<String> = streamed.iter().map(canonical).collect();
                assert_eq!(refusals, [canonical(refusal)], "{format} {name}");
            }
            None => {
                let last = streamed.last().expect("a part");
                assert_eq!(last["type"], "finish", "{format} {name}");
            }
        }
    }

    let runs = fixture["runs"].as_array().expect("runs");
    assert_eq!(runs.len(), 4);
    for run in runs {
        let (format, name) = (run["format"].as_str().expect("a format"), &run["name"]);
        let replies: Vec<&str> = run["replies"]
            .as_array()
            .expect("replies")
            .iter()
            .map(|key| fixture["replies"][format][key.as_str().expect("a key")].as_str())
            .map(|reply| reply.expect("a reply"))
            .collect();
        let (provider, transport) = recording(&fixture, &replies);
        let setup = &run["run"];
        let agent = &setup["agent"];
        let ran = Arc::new(AtomicUsize::new(0));
        let mut options = AgentOptions::<()>::default();
        options.name = agent["name"].as_str().expect("a name").to_owned();
        options.tools = agent["tools"]
            .as_array()
            .expect("tools")
            .iter()
            .map(|spec| {
                Arc::new(Stub { spec: spec.clone(), ran: Arc::clone(&ran) }) as Arc<dyn Tool>
            })
            .collect();
        options.middleware = match run["middleware"].as_array().map(Vec::as_slice) {
            Some([]) => Vec::new(),
            Some([only]) if only == "tool-content-as-value" => vec![output_only()],
            other => panic!("an unknown middleware: {other:?}"),
        };
        let clock = &agent["clock"];
        let (start, step) = (clock["start"].as_u64(), clock["step"].as_u64());
        options.clock = Some(Arc::new(fixed_clock(start.expect("a start"), step.expect("a step"))));
        let prefix = setup["ids"]["prefix"].as_str().expect("a prefix");
        options.ids = Some(Arc::new(sequential_ids(prefix)));
        let max_steps = agent["budget"]["maxSteps"].as_u64().expect("maxSteps");
        let model = model_of(&fixture, &provider, format);
        let defined = define_agent(model, Budget::new(max_steps), options).expect("an agent");
        let input = setup["input"].as_str().expect("a text input");
        let handle = defined.run(input, RunOptions::default()).expect("a run");
        let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(handle));
        let events: Vec<String> = events.iter().map(|event| canonical(&json!(event))).collect();

        assert_eq!(ran.load(Ordering::SeqCst), 1, "{format} {name}");
        assert_eq!(sent_of(&transport), canonical_each(&run["sent"]), "{format} {name}");
        assert_eq!(events, canonical_each(&run["events"]), "{format} {name}");
    }
    assert_eq!(denial.attempts(), Vec::new());
}
