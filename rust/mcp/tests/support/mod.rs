// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The test doubles of lugos-mcp (ADR 0027, section 6): the shared MCP fixtures and a transport
//! that replays their exchanges, an MCP 2026-07-28 server written by hand and answered in
//! process, and the lugos side of the runs (scripted agents, resumes through JSON). Nothing here
//! opens a connection: every request goes through a transport of this module.
#![allow(dead_code)]

pub mod checks;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::{self, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, HttpBody,
    HttpRequest, HttpResponse, HttpTransport, Message, ModelRequest, ModelStreamPart, RunHandle,
    RunOptions, SerializedRunState, Tool, define_agent,
};
use lugos_testing::{FakeModel, canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::{Map, Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

/// The protocol version the fixtures speak.
pub const VERSION: &str = "2026-07-28";

// --- The shared fixtures ---

/// A file under `conformance/fixtures/mcp/`, parsed.
pub fn fixture(path: &str) -> Value {
    let path = format!("{}/../../conformance/fixtures/mcp/{path}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("{path} is readable"));
    serde_json::from_str(&text).unwrap_or_else(|_| panic!("{path} is JSON"))
}

/// The fixture of the scenario `name`.
pub fn scenario(name: &str) -> Value {
    fixture(&format!("scenarios/{name}.json"))
}

/// A request in the fixtures' form: every header by lower-case name in name order, the body as
/// canonical JSON.
pub fn request_json(request: &HttpRequest) -> Value {
    let mut headers: Vec<(String, String)> =
        request.headers.iter().map(|(name, value)| (name.to_lowercase(), value.clone())).collect();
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

/// The requests of recorded exchanges, without their answers.
pub fn requests_of(exchanges: &Value) -> Vec<Value> {
    exchanges
        .as_array()
        .expect("exchanges")
        .iter()
        .map(|exchange| exchange["request"].clone())
        .collect()
}

// --- Responses ---

/// A body of the given chunks.
pub fn body(chunks: Vec<Vec<u8>>) -> HttpBody {
    stream::iter(chunks.into_iter().map(Ok::<_, BoxError>)).boxed()
}

/// A response with a status, headers and one chunk of body.
pub fn response(status: u16, headers: &[(&str, &str)], text: &str) -> HttpResponse {
    let headers = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned()));
    HttpResponse { status, headers: headers.collect(), body: body(vec![text.as_bytes().to_vec()]) }
}

/// A JSON answer.
pub fn json_response(value: &Value, status: u16) -> HttpResponse {
    response(status, &[("content-type", "application/json")], &value.to_string())
}

/// An SSE answer holding `messages`, cut into chunks of `split` bytes.
pub fn sse_response(messages: &[Value], split: usize) -> HttpResponse {
    let text = messages.iter().fold(String::new(), |text, message| {
        text + "event: message\ndata: " + &message.to_string() + "\n\n"
    });
    let chunks = text.as_bytes().chunks(split).map(<[u8]>::to_vec).collect();
    let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
    HttpResponse { status: 200, headers, body: body(chunks) }
}

/// A future that never completes, and sets `dropped` when it is dropped: a request in flight,
/// abandoned when the caller drops it.
fn held(dropped: Arc<AtomicBool>) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
    struct Guard(Arc<AtomicBool>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    let guard = Guard(dropped);
    async move {
        let _guard = guard;
        future::pending::<()>().await;
        Err::<HttpResponse, BoxError>("unreachable".into())
    }
    .boxed()
}

// --- A transport that replays recorded exchanges ---

/// An `HttpTransport` that answers with recorded exchanges, in the order it is asked, and records
/// each request in the fixtures' form. A recorded exchange without an answer is a request aborted
/// in flight: its future never completes, `in_flight` is set while it is held, and `dropped` once
/// the caller drops it. A request past the recorded ones is answered 500.
pub struct Replay {
    exchanges: Vec<Value>,
    pub sent: Mutex<Vec<Value>>,
    pub in_flight: Arc<AtomicBool>,
    pub dropped: Arc<AtomicBool>,
}

impl Replay {
    /// Replays `exchanges`, a fixture's list.
    pub fn new(exchanges: &Value) -> Arc<Self> {
        Arc::new(Self {
            exchanges: exchanges.as_array().expect("exchanges").clone(),
            sent: Mutex::default(),
            in_flight: Arc::default(),
            dropped: Arc::default(),
        })
    }

    /// The requests sent so far, in the fixtures' form.
    pub fn sent(&self) -> Vec<Value> {
        self.sent.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

impl HttpTransport for Replay {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut sent = self.sent.lock().unwrap_or_else(PoisonError::into_inner);
        sent.push(request_json(&request));
        let Some(exchange) = self.exchanges.get(sent.len() - 1) else {
            return future::ready(Ok(response(500, &[], "no recorded exchange"))).boxed();
        };
        let answer = &exchange["response"];
        if answer.is_null() {
            self.in_flight.store(true, Ordering::SeqCst);
            return held(Arc::clone(&self.dropped));
        }
        let status = u16::try_from(answer["status"].as_u64().expect("a status")).expect("u16");
        let text = answer["body"].as_str().expect("a body");
        let headers: Vec<(&str, &str)> =
            answer["contentType"].as_str().map(|kind| ("content-type", kind)).into_iter().collect();
        future::ready(Ok(response(status, &headers, text))).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

// --- An MCP server written by hand ---

/// The request's JSON-RPC id and what a retried `tools/call` carries.
#[derive(Debug, Clone)]
pub struct Retry {
    pub id: Value,
    pub input_responses: Option<Value>,
    pub request_state: Option<Value>,
}

/// One raw request the client sent, as the server received it.
#[derive(Debug, Clone)]
pub struct Recorded {
    pub request: HttpRequest,
    pub body: Value,
}

impl Recorded {
    /// The JSON-RPC method.
    pub fn method(&self) -> Option<&str> {
        self.body["method"].as_str()
    }

    /// The request's params.
    pub fn params(&self) -> Map<String, Value> {
        self.body["params"].as_object().cloned().unwrap_or_default()
    }

    /// A header, by name without case.
    pub fn header(&self, name: &str) -> Option<String> {
        let found = self.request.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name));
        found.map(|(_, value)| value.clone())
    }
}

/// What a `tools/call` handler answers: a result, an error message (a JSON-RPC error), or
/// `None` for a call it never answers.
pub type Handler =
    Arc<dyn Fn(&str, &Map<String, Value>, &Retry) -> Option<Result<Value, String>> + Send + Sync>;
/// A hand-written answer to a request, given with its index; `None` lets the server answer.
pub type Wire = Arc<dyn Fn(&Recorded, usize) -> Option<HttpResponse> + Send + Sync>;

/// A server listing `tools` and answering `tools/call` with its handler, as the official server
/// SDK does in the reference's tests (`test/conformance/in-process-server.ts`), as JSON or as an
/// SSE stream; it records each raw request. A behaviour the SDK server would not produce comes
/// from `wire`, a hand-written answer.
pub struct McpServer {
    pub name: String,
    pub tools: Vec<Value>,
    pub call: Handler,
    pub page_size: Option<usize>,
    pub wire: Option<Wire>,
    pub sse: bool,
    pub requests: Mutex<Vec<Recorded>>,
    /// Set when the future of a call the handler never answers is dropped.
    pub dropped: Arc<AtomicBool>,
}

impl McpServer {
    /// A server listing `tools` whose tool calls answer `ok`.
    pub fn new(name: &str, tools: Vec<Value>) -> Self {
        Self {
            name: name.to_owned(),
            tools,
            call: Arc::new(|_, _, _| Some(Ok(text_result("ok")))),
            page_size: None,
            wire: None,
            sse: false,
            requests: Mutex::default(),
            dropped: Arc::default(),
        }
    }

    /// The same server, answering tool calls with `call`.
    pub fn answering<F>(mut self, call: F) -> Self
    where
        F: Fn(&str, &Map<String, Value>, &Retry) -> Option<Result<Value, String>>
            + Send
            + Sync
            + 'static,
    {
        self.call = Arc::new(call);
        self
    }

    /// The same server, with hand-written answers.
    pub fn with_wire<F>(mut self, wire: F) -> Self
    where
        F: Fn(&Recorded, usize) -> Option<HttpResponse> + Send + Sync + 'static,
    {
        self.wire = Some(Arc::new(wire));
        self
    }

    /// The same server, listing `size` tools a page.
    pub fn paged(mut self, size: usize) -> Self {
        self.page_size = Some(size);
        self
    }

    /// The same server, answering as SSE streams.
    pub fn streaming(mut self) -> Self {
        self.sse = true;
        self
    }

    /// Every request received so far.
    pub fn requests(&self) -> Vec<Recorded> {
        self.requests.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// The recorded requests whose JSON-RPC method is `method`.
    pub fn calls(&self, method: &str) -> Vec<Recorded> {
        self.requests().into_iter().filter(|recorded| recorded.method() == Some(method)).collect()
    }

    fn answer(&self, recorded: &Recorded) -> Option<Value> {
        let (id, params) = (recorded.body["id"].clone(), recorded.params());
        let meta = json!({ "io.modelcontextprotocol/serverInfo": { "name": self.name, "version": "1.0.0" } });
        let mut result = match recorded.method() {
            Some("server/discover") => json!({
                "supportedVersions": [VERSION],
                "capabilities": { "tools": { "listChanged": true } },
            }),
            Some("tools/list") => {
                let start = params.get("cursor").and_then(Value::as_str).map_or(0, |cursor| {
                    cursor.parse::<usize>().expect("a cursor this server wrote")
                });
                let end =
                    (start + self.page_size.unwrap_or(self.tools.len())).min(self.tools.len());
                let mut page = json!({ "tools": self.tools[start..end] });
                if end < self.tools.len() {
                    page["nextCursor"] = json!(end.to_string());
                }
                page
            }
            Some("tools/call") => {
                let retry = Retry {
                    id: id.clone(),
                    input_responses: params.get("inputResponses").cloned(),
                    request_state: params.get("requestState").cloned(),
                };
                let arguments = params.get("arguments").and_then(Value::as_object).cloned();
                let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
                match (self.call)(name, &arguments.unwrap_or_default(), &retry)? {
                    Ok(result) => result,
                    Err(message) => {
                        let error = json!({ "code": -32603, "message": message });
                        return Some(json!({ "jsonrpc": "2.0", "id": id, "error": error }));
                    }
                }
            }
            other => {
                let message = format!("Method not found: {}", other.unwrap_or("undefined"));
                let error = json!({ "code": -32601, "message": message });
                return Some(json!({ "jsonrpc": "2.0", "id": id, "error": error }));
            }
        };
        let mut complete = json!({ "resultType": "complete" });
        for (key, value) in result.as_object_mut().expect("an object result").iter() {
            complete[key] = value.clone();
        }
        complete["_meta"] = meta;
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": complete }))
    }
}

impl HttpTransport for McpServer {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = serde_json::from_slice(&request.body).unwrap_or(json!({}));
        let recorded = Recorded { request, body };
        let index = {
            let mut requests = self.requests.lock().unwrap_or_else(PoisonError::into_inner);
            requests.push(recorded.clone());
            requests.len() - 1
        };
        if let Some(answer) = self.wire.as_ref().and_then(|wire| wire(&recorded, index)) {
            return future::ready(Ok(answer)).boxed();
        }
        match self.answer(&recorded) {
            None => held(Arc::clone(&self.dropped)),
            Some(message) if self.sse => future::ready(Ok(sse_response(&[message], 7))).boxed(),
            Some(message) => future::ready(Ok(json_response(&message, 200))).boxed(),
        }
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// A listed tool, with an empty object schema unless `extra` gives an `inputSchema`.
pub fn tool(name: &str, description: Option<&str>, extra: Value) -> Value {
    let mut listed = json!({ "name": name, "inputSchema": { "type": "object", "properties": {} } });
    if let Some(description) = description {
        listed["description"] = json!(description);
    }
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        listed[key] = value;
    }
    listed
}

/// A text-only `tools/call` result.
pub fn text_result(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }] })
}

/// An `input_required` result; `requestState` only when given.
pub fn input_required(input_requests: Option<Value>, request_state: Option<&str>) -> Value {
    let mut result = json!({ "resultType": "input_required" });
    if let Some(requests) = input_requests {
        result["inputRequests"] = requests;
    }
    if let Some(state) = request_state {
        result["requestState"] = json!(state);
    }
    result
}

/// A form-mode `elicitation/create` input request.
pub fn form(message: &str, schema: Value) -> Value {
    json!({ "method": "elicitation/create", "params": { "message": message, "requestedSchema": schema } })
}

/// A one-question form: MCP's boolean primitive.
pub fn yes_no() -> Value {
    json!({ "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"] })
}

// --- The lugos side of the runs ---

/// A fixture's scripted turns.
pub fn turns_of(script: &Value) -> Vec<Vec<ModelStreamPart>> {
    serde_json::from_value(script.clone()).expect("scripted turns")
}

/// A model reply that calls `calls`, in order, with ids `call-1`, `call-2`, and so on.
pub fn call_turn(calls: &[(&str, Value)]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(index, (name, input))| {
            let id = format!("call-{}", index + 1);
            json!({ "type": "tool-call", "callId": id, "name": name, "input": input.to_string() })
        })
        .collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    serde_json::from_value(Value::Array(parts)).expect("a turn")
}

/// A model reply that ends the run with `text`.
pub fn text_turn(text: &str) -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
    .expect("a turn")
}

/// An agent over `tools` whose model follows `script`, with a fixed clock and ids.
pub fn scripted_agent(
    tools: &[Arc<dyn Tool>],
    script: Vec<Vec<ModelStreamPart>>,
    ids: &str,
    name: &str,
    max_steps: u64,
) -> (Agent, Arc<FakeModel>) {
    let model = Arc::new(fake_model(script));
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools.to_vec();
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(ids)));
    let agent = define_agent(model.clone(), Budget::new(max_steps), options).expect("an agent");
    (agent, model)
}

/// The agent of a test: named `assistant`, ids `cf-`, at most four steps.
pub fn agent(
    tools: &[Arc<dyn Tool>],
    script: Vec<Vec<ModelStreamPart>>,
) -> (Agent, Arc<FakeModel>) {
    scripted_agent(tools, script, "cf-", "assistant", 4)
}

/// The tool results the model received in `request`, in order, as JSON.
pub fn tool_results_in(request: Option<&ModelRequest>) -> Vec<Value> {
    let messages = request.map(|request| request.messages.clone()).unwrap_or_default();
    messages
        .iter()
        .filter(|message| matches!(message, Message::Tool { .. }))
        .flat_map(|message| {
            let json = serde_json::to_value(message).expect("JSON");
            json["content"].as_array().cloned().unwrap_or_default()
        })
        .collect()
}

/// Every event of a run.
pub fn events(handle: RunHandle) -> Vec<AgentEvent> {
    block_on(handle.collect())
}

/// The outputs of the tool results among a run's events.
pub fn outputs(handle: RunHandle) -> Vec<Value> {
    events(handle)
        .into_iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.output),
            _ => None,
        })
        .collect()
}

/// The outputs of a run whose model calls `name` once with `input`.
pub fn call_once(tools: &[Arc<dyn Tool>], name: &str, input: Value) -> Vec<Value> {
    let (agent, _) = agent(tools, vec![call_turn(&[(name, input)]), text_turn("Done.")]);
    outputs(agent.run("Go.", RunOptions::default()).expect("a run"))
}

/// The state as a restarted process reads it back: through JSON text only.
pub fn through_json(state: &SerializedRunState) -> SerializedRunState {
    let text = serde_json::to_string(state).expect("JSON");
    serde_json::from_str(&text).expect("a state")
}

/// Resumes `state`, after a JSON round trip, approving every pending request with `content`.
pub fn resume_approved(agent: &Agent, state: &SerializedRunState, content: Value) -> RunHandle {
    let restored = through_json(state);
    let approvals: Approvals = restored
        .approvals
        .iter()
        .map(|request| {
            let answer = ApprovalAnswer::Approved { input: None, content: Some(content.clone()) };
            (request.request_id.clone(), answer)
        })
        .collect();
    agent.resume(&restored, approvals, RunOptions::default()).expect("a resume")
}

/// The code of an error output.
pub fn code_of(output: &Value) -> Option<&str> {
    output["code"].as_str()
}
