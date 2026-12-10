// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port packages/provider-http/test/acceptance/media.test.ts at M21's pin move (ADR 0026
//! §7).
//!
//! Image and file parts in the three wire formats (M20, ADR 0025 §1 to §4), over a recording
//! transport. The expected bodies are the reference test's, hand-built from each format's
//! documentation; Open Responses bodies are also checked against the vendored excerpt. Each base64
//! payload is compared as the reference's record of it (byte size and SHA-256): the test replaces
//! each payload it sends by that record before comparing. Rust's test crates have no SHA-256, so
//! the two records are the reference's constants rather than computed here.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, Message, Middleware, ModelPort,
    ModelRequest, ModelStreamPart, RunInput, RunOptions, Tool, ToolContext, ToolOutput, ToolPart,
    ToolResultKind, ToolSpec, UserPart, define_agent, tool_content,
};
use lugos_provider_http::{HttpProvider, MessagesOptions, ProviderError, resolvable};
use lugos_testing::deny_network;
use serde_json::{Map, Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{BASE_URL, Scripted, parts, provider_with, reply};

/// A real 1×1 PNG and a one-page PDF, base64-encoded.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PDF: &str = "JVBERi0xLjAKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqIDIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iaiAzIDAgb2JqPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCAzIDNdL1BhcmVudCAyIDAgUj4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSPj4KJSVFT0YK";
/// The two payloads as the reference's fixtures record them.
const PNG_RECORD: &str =
    "<70 bytes, sha256 497790947d4666760ce38f3c00e852c71fdb66cae849bae8e9ede352719e1581>";
const PDF_RECORD: &str =
    "<189 bytes, sha256 cd9286fff7c20f29cccbe2d9b6474ca9b4f2ebbf5214345aabefd07aff4a9ba1>";

const IMAGE_URL: &str = "https://example.test/chart.png?sig=x";
const PDF_URL: &str = "https://example.test/report.pdf?sig=y";

fn text(value: &str) -> Value {
    json!({ "type": "text", "text": value })
}

fn png() -> Value {
    json!({ "type": "image", "mediaType": "image/png", "data": PNG })
}

fn png_by_url() -> Value {
    json!({ "type": "image", "mediaType": "image/png", "url": IMAGE_URL })
}

fn pdf() -> Value {
    json!({ "type": "file", "mediaType": "application/pdf", "filename": "report.pdf", "data": PDF })
}

fn pdf_by_url() -> Value {
    json!({ "type": "file", "mediaType": "application/pdf", "url": PDF_URL })
}

fn user(content: &[Value]) -> Value {
    json!([{ "role": "user", "content": content }])
}

/// FR-MED5's user messages: one text part; text and inline PNG; PNG by URL; inline PDF.
fn inputs() -> Vec<Value> {
    vec![
        user(&[text("Describe the chart.")]),
        user(&[text("Describe the chart."), png()]),
        user(&[png_by_url()]),
        user(&[text("Summarise the report."), pdf()]),
    ]
}

/// A tool exchange whose first result is tool content with an image and a PDF.
fn tool_exchange() -> Value {
    json!([
        { "role": "user", "content": [text("Plot the sales.")] },
        { "role": "assistant", "content": [
            { "type": "tool-call", "callId": "call_1", "name": "plot", "input": "{}" },
            { "type": "tool-call", "callId": "call_2", "name": "count", "input": "{}" },
        ] },
        { "role": "tool", "content": [
            { "type": "tool-result", "callId": "call_1", "name": "plot", "kind": "content",
              "output": { "months": 12 }, "content": [text("Chart:"), png(), pdf()] },
            { "type": "tool-result", "callId": "call_2", "name": "count", "kind": "value", "output": 3 },
        ] },
    ])
}

fn request_of(messages: &Value) -> ModelRequest {
    serde_json::from_value(json!({
        "messages": messages,
        "tools": [],
        "toolChoice": "auto",
        "responseFormat": { "type": "text" },
    }))
    .expect("a model request")
}

/// The response body of a hand-written cassette of this package.
fn cassette_reply(path: &str) -> String {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../typescript/packages/provider-http/test/cassettes")
        .join(path);
    let cassette: Value =
        serde_json::from_str(&std::fs::read_to_string(file).expect("a cassette")).expect("JSON");
    cassette["response"]["body"].as_str().expect("a body").to_owned()
}

#[derive(Clone, Copy, Debug)]
enum Format {
    Chat,
    Responses,
    Messages,
}

const FORMATS: [Format; 3] = [Format::Chat, Format::Responses, Format::Messages];

impl Format {
    fn model(self, provider: &HttpProvider) -> Arc<dyn ModelPort> {
        match self {
            Self::Chat => provider.chat("m", Default::default()),
            Self::Responses => provider.responses("m", Default::default()),
            Self::Messages => {
                let mut options = MessagesOptions::default();
                options.max_tokens = 64;
                provider.messages("m", options)
            }
        }
        .expect("a model")
    }

    fn folder(self) -> (&'static str, &'static str) {
        match self {
            Self::Chat => ("contract", "chat-completions"),
            Self::Responses => ("responses-contract", "responses"),
            Self::Messages => ("messages-contract", "messages"),
        }
    }

    fn text(self) -> String {
        let (folder, path) = self.folder();
        cassette_reply(&format!("{folder}/text-reply/001-post-v1-{path}.json"))
    }

    fn tool_call(self) -> String {
        let (folder, path) = self.folder();
        cassette_reply(&format!("{folder}/tool-call-reply/001-post-v1-{path}.json"))
    }
}

/// What a recording transport saw of one request: its URL, its body as sent, and its body with
/// each payload replaced by its record.
struct Sent {
    url: String,
    text: String,
    body: Value,
}

/// A model of `format` whose transport answers request n with stream n of `replies`.
fn recording(format: Format, replies: &[String]) -> (Arc<dyn ModelPort>, Scripted) {
    let answers =
        replies.iter().map(|body| reply(200, &[("content-type", "text/event-stream")], body));
    let transport = Scripted::new(answers.collect());
    let provider = provider_with(Arc::new(transport.clone()), |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        config.max_retries = 0;
    });
    (format.model(&provider), transport)
}

fn sent(transport: &Scripted) -> Vec<Sent> {
    let sent = |request: &lugos_provider_http::HttpRequest| {
        let text = String::from_utf8(request.body.clone()).expect("UTF-8");
        let recorded = text.replace(PNG, PNG_RECORD).replace(PDF, PDF_RECORD);
        let body = serde_json::from_str(&recorded).expect("a JSON body");
        Sent { url: request.url.clone(), text, body }
    };
    transport.requests().iter().map(sent).collect()
}

/// Sends each message list through one model call of `format`; the bodies sent, recorded.
fn bodies(format: Format, messages: &[Value]) -> Vec<Value> {
    let (model, transport) = recording(format, &vec![format.text(); messages.len()]);
    for one in messages {
        parts(model.as_ref(), request_of(one));
    }
    sent(&transport).into_iter().map(|sent| sent.body).collect()
}

/// A run's outcome: the tool's executions, the requests sent and the events.
struct Ran {
    executed: usize,
    sent: Vec<Sent>,
    events: Vec<Value>,
}

/// A get_weather tool returning tool content with an image, counting its executions.
struct Weather(Arc<AtomicUsize>);

impl Tool for Weather {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "get_weather".to_owned(),
            description: "Returns the current weather in a city.".to_owned(),
            input_schema: json!({ "type": "object" }).as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.0.fetch_add(1, Ordering::SeqCst);
        let parts: Vec<UserPart> =
            serde_json::from_value(json!([text("Radar:"), png()])).expect("parts");
        async move { Ok(tool_content(parts, json!({ "sky": "clear" }))) }.boxed()
    }
}

fn run(format: Format, middleware: Vec<Middleware>) -> Ran {
    let executed = Arc::new(AtomicUsize::new(0));
    let (model, transport) = recording(format, &[format.tool_call(), format.text()]);
    let mut options = AgentOptions::<()>::default();
    options.name = "forecaster".to_owned();
    options.tools = vec![Arc::new(Weather(Arc::clone(&executed))) as Arc<dyn Tool>];
    options.middleware = middleware;
    let agent = define_agent(model, Budget::new(2), options).expect("an agent");
    let handle = agent.run("What is the weather in Paris?", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(handle));
    Ran {
        executed: executed.load(Ordering::SeqCst),
        sent: sent(&transport),
        events: events.iter().map(|event| json!(event)).collect(),
    }
}

fn usages(events: &[Value]) -> usize {
    events.iter().filter(|event| event["type"] == "usage").count()
}

/// The README's remedy: a middleware that sends each tool content's output alone.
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

/// FR-MED5: given user messages with one text part, text and an inline PNG, a PNG by URL and an
/// inline PDF with its filename, when httpProvider({fetch}).chat(…) sends them over a recording
/// fetch, then the bodies equal the hand-built fixtures (image_url.url a data URL or the URL,
/// file.file_data a data URL with filename), one text part stays a string, and each payload is
/// recorded as its byte size and SHA-256
#[test]
fn chat_bodies() {
    let sent = bodies(Format::Chat, &inputs());

    let messages: Vec<Value> = sent.iter().map(|body| body["messages"].clone()).collect();
    assert_eq!(
        messages,
        [
            json!([{ "role": "user", "content": "Describe the chart." }]),
            json!([{ "role": "user", "content": [
                { "type": "text", "text": "Describe the chart." },
                { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{PNG_RECORD}") } },
            ] }]),
            json!([{ "role": "user", "content": [
                { "type": "image_url", "image_url": { "url": IMAGE_URL } },
            ] }]),
            json!([{ "role": "user", "content": [
                { "type": "text", "text": "Summarise the report." },
                { "type": "file", "file": {
                    "filename": "report.pdf",
                    "file_data": format!("data:application/pdf;base64,{PDF_RECORD}"),
                } },
            ] }]),
        ]
    );
}

/// FR-MED6: given Chat Completions with a tool returning tool content, and a PDF by URL, and the
/// same runs on Responses and Messages, when the runs go, then on Chat the tool ran once, the next
/// model call yields an error part ProviderError mapping_unsupported of status 0, not retryable,
/// requestSent false, with no request seen for it, and the run ends run.error with that code and
/// no usage charged for it; with a prepareModel middleware replacing tool content by its output
/// Chat sends; the other two formats send
#[test]
fn chat_refuses_tool_content_and_files_by_url() {
    // The model calls alone: each refused before any request.
    for messages in [tool_exchange(), user(&[pdf_by_url()])] {
        let (model, transport) = recording(Format::Chat, &[]);
        let streamed = parts(model.as_ref(), request_of(&messages));
        assert!(transport.requests().is_empty());
        assert_eq!(streamed.len(), 1);
        let ModelStreamPart::Error { error, request_sent } = &streamed[0] else {
            panic!("not an error part: {:?}", streamed[0]);
        };
        assert_eq!(*request_sent, Some(false));
        let error = ProviderError::from_value(error).expect("a provider error");
        assert_eq!(
            (error.code.as_str(), error.status, error.retryable),
            ("mapping_unsupported", 0, false)
        );
    }

    let chat = run(Format::Chat, Vec::new());
    assert_eq!(chat.executed, 1);
    assert_eq!(chat.sent.len(), 1);
    assert_eq!(usages(&chat.events), 1);
    let last = chat.events.last().expect("an event");
    assert_eq!(
        (&last["type"], &last["error"]["code"]),
        (&json!("run.error"), &json!("mapping_unsupported"))
    );

    // The README's remedy: a middleware that sends each tool content's output alone.
    let remedied = run(Format::Chat, vec![output_only()]);
    assert_eq!(remedied.sent.len(), 2);
    let messages = remedied.sent[1].body["messages"].as_array().cloned().unwrap_or_default();
    assert!(messages.contains(&json!({
        "role": "tool",
        "tool_call_id": "call-1",
        "content": "{\"sky\":\"clear\"}",
    })));
    let last = remedied.events.last().expect("an event");
    assert_eq!((&last["type"], &last["stopReason"]), (&json!("run.finished"), &json!("end")));

    for format in [Format::Responses, Format::Messages] {
        let sent = run(format, Vec::new());
        assert_eq!(sent.sent.len(), 2, "{format:?}");
        let last = sent.events.last().expect("an event");
        assert_eq!(
            (&last["type"], &last["stopReason"]),
            (&json!("run.finished"), &json!("end")),
            "{format:?}"
        );
    }
}

/// FR-MED7: given the FR-MED5 inputs and tool content with an image and a PDF, when
/// httpProvider(…).responses(…) sends them, then the parts are input_text, input_image.image_url
/// and input_file (file_data a data URL, file_url, filename), tool content gives an output array
/// whose text comes first, a value result stays a string, and every body validates against the
/// vendored CreateResponseBody
#[test]
fn responses_bodies() {
    let mut messages = inputs();
    messages.extend([user(&[pdf_by_url()]), tool_exchange()]);
    let sent = bodies(Format::Responses, &messages);

    let user = |content: Value| json!({ "type": "message", "role": "user", "content": content });
    let image = json!({ "type": "input_image", "image_url": format!("data:image/png;base64,{PNG_RECORD}") });
    let document = json!({
        "type": "input_file",
        "filename": "report.pdf",
        "file_data": format!("data:application/pdf;base64,{PDF_RECORD}"),
    });
    let inputs: Vec<Value> = sent.iter().map(|body| body["input"].clone()).collect();
    assert_eq!(
        inputs,
        [
            json!([user(json!([{ "type": "input_text", "text": "Describe the chart." }]))]),
            json!([user(json!([{ "type": "input_text", "text": "Describe the chart." }, image]))]),
            json!([user(json!([{ "type": "input_image", "image_url": IMAGE_URL }]))]),
            json!([user(
                json!([{ "type": "input_text", "text": "Summarise the report." }, document])
            )]),
            json!([user(json!([{ "type": "input_file", "file_url": PDF_URL }]))]),
            json!([
                user(json!([{ "type": "input_text", "text": "Plot the sales." }])),
                { "type": "function_call", "call_id": "call_1", "name": "plot", "arguments": "{}" },
                { "type": "function_call", "call_id": "call_2", "name": "count", "arguments": "{}" },
                { "type": "function_call_output", "call_id": "call_1", "output": [
                    { "type": "input_text", "text": "{\"months\":12}" },
                    { "type": "input_text", "text": "Chart:" },
                    image,
                    document,
                ] },
                { "type": "function_call_output", "call_id": "call_2", "output": "3" },
            ]),
        ]
    );

    let excerpt = Excerpt::load();
    for body in &sent {
        assert_eq!(excerpt.validate(body), Vec::<String>::new());
    }
    // The check catches a part outside the schema.
    let mut wrong = sent[0].clone();
    wrong["input"] = json!([{ "type": "input_image", "image_url": 1 }]);
    assert_ne!(excerpt.validate(&wrong), Vec::<String>::new());
}

/// FR-MED8: given the FR-MED7 inputs, when httpProvider(…).messages(…) sends them, then images and
/// PDFs are image and document blocks with a base64 source and a separate media_type, or a url
/// source, title from filename, and tool_result.content is a text block then one block per part
#[test]
fn messages_bodies() {
    let mut messages = inputs();
    messages.extend([user(&[pdf_by_url()]), tool_exchange()]);
    let sent = bodies(Format::Messages, &messages);

    let image = json!({
        "type": "image",
        "source": { "type": "base64", "media_type": "image/png", "data": PNG_RECORD },
    });
    let document = json!({
        "type": "document",
        "source": { "type": "base64", "media_type": "application/pdf", "data": PDF_RECORD },
        "title": "report.pdf",
    });
    let found: Vec<Value> = sent.iter().map(|body| body["messages"].clone()).collect();
    assert_eq!(
        found,
        [
            user(&[text("Describe the chart.")]),
            user(&[text("Describe the chart."), image.clone()]),
            user(&[json!({ "type": "image", "source": { "type": "url", "url": IMAGE_URL } })]),
            user(&[text("Summarise the report."), document.clone()]),
            user(&[json!({ "type": "document", "source": { "type": "url", "url": PDF_URL } })]),
            json!([
                { "role": "user", "content": [text("Plot the sales.")] },
                { "role": "assistant", "content": [
                    { "type": "tool_use", "id": "call_1", "name": "plot", "input": {} },
                    { "type": "tool_use", "id": "call_2", "name": "count", "input": {} },
                ] },
                { "role": "user", "content": [
                    { "type": "tool_result", "tool_use_id": "call_1", "content": [
                        text("{\"months\":12}"),
                        text("Chart:"),
                        image,
                        document,
                    ] },
                    { "type": "tool_result", "tool_use_id": "call_2", "content": "3" },
                ] },
            ]),
        ]
    );
}

/// FR-MED17: given runs with URL parts through the three formats, under denyNetwork(), when the
/// model calls are made, then the only request is the recording fetch’s, the URL appears verbatim
/// in its body and nothing else is fetched
#[test]
fn urls_are_sent_verbatim_and_never_fetched() {
    let denial = deny_network();
    for format in FORMATS {
        let input = match format {
            Format::Chat => vec![text("Describe the chart."), png_by_url()],
            _ => vec![text("Describe both."), png_by_url(), pdf_by_url()],
        };
        let input: Vec<UserPart> = serde_json::from_value(json!(input)).expect("parts");
        let (model, transport) = recording(format, &[format.text()]);
        let mut options = AgentOptions::<()>::default();
        options.name = "reader".to_owned();
        let agent = define_agent(model, Budget::new(1), options).expect("an agent");
        let handle = agent.run(RunInput::from(input), RunOptions::default()).expect("a run");
        let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(handle));

        let last = json!(events.last().expect("an event"));
        assert_eq!((&last["type"], &last["stopReason"]), (&json!("run.finished"), &json!("end")));
        let sent = sent(&transport);
        let origins: Vec<&str> =
            sent.iter().map(|sent| &sent.url[..BASE_URL.len() - "/v1".len()]).collect();
        assert_eq!(origins, ["https://api.example.invalid"], "{format:?}");
        assert!(sent[0].text.contains(&json!(IMAGE_URL).to_string()), "{format:?}");
        if !matches!(format, Format::Chat) {
            assert!(sent[0].text.contains(&json!(PDF_URL).to_string()), "{format:?}");
        }
    }
    assert_eq!(denial.attempts(), Vec::new());
}

// A compact check of a value against the vendored Open Responses excerpt: the JSON Schema
// keywords `acceptance_responses_schema.rs` (FR-OR2) reads, the same way.
type Schema = Map<String, Value>;

fn schema_of(value: &Value) -> Schema {
    value.as_object().cloned().unwrap_or_default()
}

fn list_of(value: Option<&Value>) -> Vec<Value> {
    value.and_then(Value::as_array).cloned().unwrap_or_default()
}

fn type_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Array(_) => "array",
        Value::Number(number) if number.is_i64() || number.is_u64() => "integer",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        Value::String(_) => "string",
        Value::Object(_) => "object",
    }
}

struct Excerpt {
    schemas: Schema,
    body: Schema,
}

impl Excerpt {
    fn load() -> Self {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
            "../../typescript/packages/provider-http/test/fixtures/open-responses-2026-04-24/openapi-excerpt.json",
        );
        let root: Value =
            serde_json::from_str(&std::fs::read_to_string(path).expect("the excerpt"))
                .expect("JSON");
        let schemas = schema_of(&root["components"]["schemas"]);
        let body = &root["paths"]["/responses"]["post"]["requestBody"]["content"]["application/json"]
            ["schema"];
        let excerpt = Self { schemas, body: Schema::new() };
        let body = excerpt.resolve(&body["$ref"]);
        Self { body, ..excerpt }
    }

    fn resolve(&self, reference: &Value) -> Schema {
        let name = reference.as_str().unwrap_or_default().replace("#/components/schemas/", "");
        self.schemas.get(&name).map(schema_of).unwrap_or_default()
    }

    fn validate(&self, value: &Value) -> Vec<String> {
        self.check(value, &self.body, "body")
    }

    fn check(&self, value: &Value, schema: &Schema, path: &str) -> Vec<String> {
        if let Some(reference) = schema.get("$ref") {
            return self.check(value, &self.resolve(reference), path);
        }
        let mut problems: Vec<String> = list_of(schema.get("allOf"))
            .iter()
            .flat_map(|nested| self.check(value, &schema_of(nested), path))
            .collect();
        for keyword in ["anyOf", "oneOf"] {
            let Some(branches) = schema.get(keyword) else { continue };
            let matched = list_of(Some(branches))
                .iter()
                .filter(|nested| self.check(value, &schema_of(nested), path).is_empty())
                .count();
            if matched == 0 || (keyword == "oneOf" && matched > 1) {
                problems.push(format!("{path}: matches {matched} {keyword} branches"));
            }
        }
        if let Some(declared) = schema.get("type") {
            let types = match declared {
                Value::Array(types) => types.clone(),
                one => vec![one.clone()],
            };
            let actual = type_of(value);
            if !types.iter().any(|kind| kind == actual || (kind == "number" && actual == "integer"))
            {
                problems.push(format!("{path}: expected {types:?}, got {actual}"));
                return problems;
            }
        }
        if schema.get("enum").is_some() && !list_of(schema.get("enum")).contains(value) {
            problems.push(format!("{path}: {value} is not in its enum"));
        }
        if schema.get("const").is_some_and(|constant| constant != value) {
            problems.push(format!("{path}: not its const"));
        }
        if let Value::Object(object) = value {
            for field in list_of(schema.get("required")) {
                if field.as_str().is_some_and(|field| !object.contains_key(field)) {
                    problems
                        .push(format!("{path}.{}: missing", field.as_str().unwrap_or_default()));
                }
            }
            for (field, nested) in schema_of(schema.get("properties").unwrap_or(&Value::Null)) {
                if let Some(inner) = object.get(&field) {
                    problems.extend(self.check(
                        inner,
                        &schema_of(&nested),
                        &format!("{path}.{field}"),
                    ));
                }
            }
        }
        if let (Value::Array(items), Some(item)) = (value, schema.get("items")) {
            for (index, inner) in items.iter().enumerate() {
                problems.extend(self.check(inner, &schema_of(item), &format!("{path}[{index}]")));
            }
        }
        problems
    }
}
