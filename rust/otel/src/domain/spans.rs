// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Spans as a pure fold over a run's events (ADR 0010, section 5): each event and the time it was
//! observed give the next state and the span operations to apply. The runtime applies them to the
//! caller's tracer; this file knows nothing of OpenTelemetry.

use lugos_core::{AgentEvent, RunInput, ToolResultKind, UserPart, json_text};
use serde_json::{Map, Value, json};
use std::sync::Arc;

/// The version of the GenAI semantic conventions the spans follow.
pub const GEN_AI_SEMCONV: &str = "v0.1.0";

/// Span attributes, by name. Values are JSON: the content attributes hold the conventions' message
/// objects, which the caller's span may record as JSON text.
pub type Attributes = Map<String, Value>;

/// Whether spans record message content: the run's input and output and the tool calls'
/// arguments and results. Off by default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub enum Content {
    /// No content: the default.
    #[default]
    None,
    /// Content in the spans' attributes.
    Span,
}

/// Where a recorded text comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum RedactWhere {
    /// The run's input.
    User,
    /// The run's output.
    Assistant,
    /// A tool call's arguments.
    ToolArguments,
    /// A tool call's result.
    ToolResult,
}

/// The caller's redaction: the text with what must not be recorded replaced.
pub type Redact = Arc<dyn Fn(&str, RedactWhere) -> String + Send + Sync>;

/// The caller's prompt: its name and version, recorded on each `chat` span.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt {
    /// `gen_ai.prompt.name`.
    pub name: String,
    /// `gen_ai.prompt.version`.
    pub version: String,
}

// Attribute names of semantic-conventions-genai v0.1.0, copied rather than imported.
const OPERATION: &str = "gen_ai.operation.name";
const PROVIDER: &str = "gen_ai.provider.name";
const MODEL: &str = "gen_ai.request.model";
const AGENT_ID: &str = "gen_ai.agent.id";
const INPUT_TOKENS: &str = "gen_ai.usage.input_tokens";
const OUTPUT_TOKENS: &str = "gen_ai.usage.output_tokens";
const ERROR_TYPE: &str = "error.type";
// lugos's own attributes, outside the gen_ai namespace.
const STOP_REASON: &str = "lugos.stop_reason";

/// What a span operation does: a start names the span and tells its kind (`client` or not), an
/// end whether its status is ERROR.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum OpKind {
    Start { name: String, client: bool },
    Set,
    End { failed: bool },
}

/// A span operation, keyed `agent`, `chat:<step>` or `tool:<callId>`, at a time in ms.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SpanOp {
    pub(crate) key: String,
    pub(crate) op: OpKind,
    pub(crate) attributes: Attributes,
    pub(crate) at: u64,
}

/// The fold's state before and between events: the caller's options, then what the run's events
/// gave so far.
#[derive(Clone, Default)]
pub(crate) struct TraceState {
    pub(crate) content: Content,
    pub(crate) input: Option<RunInput>,
    pub(crate) conversation: Option<String>,
    pub(crate) agent_id: Option<String>,
    pub(crate) run_attributes: Attributes,
    pub(crate) prompt: Option<Prompt>,
    pub(crate) redact: Option<Redact>,
    /// `gen_ai.agent.name`, `gen_ai.agent.id` and `gen_ai.conversation.id`, on every span.
    pub(crate) shared: Attributes,
    pub(crate) model: Option<(String, String)>,
    /// The keys of the open spans, in the order they started.
    pub(crate) open: Vec<String>,
    /// The open chat span: its key, when it started and whether a chunk arrived.
    pub(crate) chat: Option<(String, u64, bool)>,
    /// The model call that just ended, its `end` held until the next event: a `run.error` right
    /// after it is the model call's own failure, as the metric fold reads it.
    pub(crate) held: Option<Held>,
    /// The tool calls whose span waits for their result, by span key, in call order: the result
    /// tells whether the name is one of the agent's tools, and so whether the span may carry it.
    pub(crate) pending: Vec<(String, Pending)>,
    pub(crate) tokens: (u64, u64),
}

/// The model call that just ended: its span key, attributes, end time and whether its usage is an
/// estimate.
#[derive(Debug, Clone)]
pub(crate) struct Held {
    key: String,
    attributes: Attributes,
    at: u64,
    estimated: bool,
}

/// A tool call's span, not started yet: its name, attributes and start time.
#[derive(Debug, Clone)]
pub(crate) struct Pending {
    name: String,
    attributes: Attributes,
    at: u64,
}

/// The refusals of a tool name the model gave: model output, recorded only with content.
const REFUSED: [&str; 2] = ["unknown_tool", "tool_not_offered"];

/// The value of `gen_ai.tool.name` for a name that is none of the agent's tools.
pub(crate) const OTHER_TOOL: &str = "_OTHER";

/// Whether a tool result refuses its tool's name: model output, not one of the tools.
pub(crate) fn refused_name(kind: ToolResultKind, output: &Value) -> bool {
    kind == ToolResultKind::Error && REFUSED.contains(&code_of(output).as_str())
}

/// The run's own failures after a complete reply: the model call itself succeeded.
pub(crate) const AFTER_REPLY: [&str; 4] =
    ["tool_call_missing", "output_invalid", "run_store_failed", "lease_lost"];

/// Folds `event`, observed at `now` in ms: the next state and the operations to apply. A model
/// call that ended just before is ended first: with status ERROR and `error.type` when the event
/// is a `run.error` that is its own failure (the reply was incomplete, or its usage is an
/// estimate, which the core charges for a model call that failed before its `finish`, and the
/// error is not one the run raises after a complete reply).
pub(crate) fn spans(state: &TraceState, event: &AgentEvent, now: u64) -> (TraceState, Vec<SpanOp>) {
    let mut next = state.clone();
    let mut ops = Vec::new();
    if let Some(Held { key, mut attributes, at, estimated }) = next.held.take() {
        let error = match event {
            AgentEvent::RunError { error } => {
                Some(error.code.clone().unwrap_or_else(|| error.name.clone()))
            }
            _ => None,
        };
        let failed = error.as_deref().is_some_and(|code| {
            code == "model_incomplete" || (estimated && !AFTER_REPLY.contains(&code))
        });
        if let Some(code) = error.filter(|_| failed) {
            attributes.insert(ERROR_TYPE.to_owned(), json!(code));
        }
        ops.push(SpanOp { key, op: OpKind::End { failed }, attributes, at });
    }
    ops.extend(next.fold(event, now));
    (next, ops)
}

/// The attributes of `pairs`.
fn attributes<const N: usize>(pairs: [(&str, Value); N]) -> Attributes {
    pairs.into_iter().map(|(key, value)| (key.to_owned(), value)).collect()
}

impl TraceState {
    fn fold(&mut self, event: &AgentEvent, now: u64) -> Vec<SpanOp> {
        let span = self.content == Content::Span;
        match event {
            AgentEvent::RunStarted { run_id, agent, model } => {
                self.model = model.as_deref().map(split);
                self.shared = attributes([("gen_ai.agent.name", json!(agent))]);
                let ids =
                    [(AGENT_ID, &self.agent_id), ("gen_ai.conversation.id", &self.conversation)];
                for (key, id) in ids {
                    if let Some(id) = id {
                        self.shared.insert(key.to_owned(), json!(id));
                    }
                }
                // The caller's attributes first, so that lugos's own overwrite them.
                let mut attributes = self.run_attributes.clone();
                attributes.insert(OPERATION.to_owned(), json!("invoke_agent"));
                attributes.extend(self.shared.clone());
                if let Some((_, name)) = &self.model {
                    attributes.insert(MODEL.to_owned(), json!(name));
                }
                attributes.insert("lugos.run.id".to_owned(), json!(run_id));
                if let Some(input) = self.input.as_ref().filter(|_| span) {
                    attributes.insert("gen_ai.input.messages".to_owned(), self.user_message(input));
                }
                self.start("agent".to_owned(), format!("invoke_agent {agent}"), attributes, now)
            }
            AgentEvent::StepStarted { step } => {
                let key = format!("chat:{step}");
                let mut attributes = attributes([(OPERATION, json!("chat"))]);
                if let Some((provider, name)) = &self.model {
                    attributes.insert(PROVIDER.to_owned(), json!(provider));
                    attributes.insert(MODEL.to_owned(), json!(name));
                }
                attributes.insert("gen_ai.request.stream".to_owned(), json!(true));
                if let Some(prompt) = &self.prompt {
                    attributes.insert("gen_ai.prompt.name".to_owned(), json!(prompt.name));
                    attributes.insert("gen_ai.prompt.version".to_owned(), json!(prompt.version));
                }
                attributes.extend(self.shared.clone());
                attributes.insert("lugos.step".to_owned(), json!(step));
                self.chat = Some((key.clone(), now, false));
                let name =
                    self.model.as_ref().map_or("chat".to_owned(), |(_, n)| format!("chat {n}"));
                self.start(key, name, attributes, now)
            }
            AgentEvent::TextDelta { .. } | AgentEvent::ObjectDelta { .. } => match &mut self.chat {
                Some((key, at, chunked)) if !*chunked => {
                    *chunked = true;
                    let seconds = json!(now.saturating_sub(*at) as f64 / 1000.0);
                    let attributes = attributes([("gen_ai.response.time_to_first_chunk", seconds)]);
                    vec![SpanOp { key: key.clone(), op: OpKind::Set, attributes, at: now }]
                }
                _ => Vec::new(),
            },
            AgentEvent::Usage { usage } => {
                self.tokens.0 += usage.input_tokens;
                self.tokens.1 += usage.output_tokens;
                let Some((key, ..)) = self.chat.take() else { return Vec::new() };
                let mut attributes = Attributes::new();
                if !usage.estimated {
                    attributes.insert(INPUT_TOKENS.to_owned(), json!(usage.input_tokens));
                    attributes.insert(OUTPUT_TOKENS.to_owned(), json!(usage.output_tokens));
                }
                // Each detail only when present and non-zero, as the conventions recommend.
                let details = [
                    ("gen_ai.usage.cache_read.input_tokens", usage.cached_input_tokens),
                    ("gen_ai.usage.cache_write.input_tokens", usage.cache_write_input_tokens),
                    ("gen_ai.usage.reasoning.output_tokens", usage.reasoning_tokens),
                ];
                for (name, count) in details {
                    if let Some(count) = count.filter(|count| *count > 0) {
                        attributes.insert(name.to_owned(), json!(count));
                    }
                }
                self.open.retain(|each| *each != key);
                self.held = Some(Held { key, attributes, at: now, estimated: usage.estimated });
                Vec::new()
            }
            AgentEvent::ToolCall { call } => {
                // The span starts at the call, once its result says whether the name may be
                // recorded.
                let mut attributes = self.tool(&call.name, &call.call_id);
                if span {
                    let input = serde_json::from_str(&call.input).unwrap_or(json!(call.input));
                    let arguments = self.redacted(&input, RedactWhere::ToolArguments);
                    attributes.insert("gen_ai.tool.call.arguments".to_owned(), arguments);
                }
                let waiting = Pending { name: call.name.clone(), attributes, at: now };
                self.pending.push((format!("tool:{}", call.call_id), waiting));
                Vec::new()
            }
            AgentEvent::ToolResult { result } => {
                // A resumed segment emits the result of a call whose `tool.call` an earlier one had.
                let key = format!("tool:{}", result.call_id);
                let index = self.pending.iter().position(|(each, _)| *each == key);
                let called = index.map(|index| self.pending.remove(index).1).unwrap_or_else(|| {
                    let mut attributes = self.tool(&result.name, &result.call_id);
                    attributes.insert("lugos.resumed".to_owned(), json!(true));
                    Pending { name: result.name.clone(), attributes, at: now }
                });
                let Pending { name, attributes: mut named, at } = called;
                let mut span_name = format!("execute_tool {name}");
                if refused_name(result.kind, &result.output) {
                    span_name = "execute_tool".to_owned();
                    named.insert("gen_ai.tool.name".to_owned(), json!(OTHER_TOOL));
                    if span {
                        named.insert("lugos.tool.requested_name".to_owned(), json!(name));
                    }
                }
                let mut ops = self.start(key.clone(), span_name, named, at);
                let failed = result.kind == ToolResultKind::Error;
                let attributes = match result.kind {
                    ToolResultKind::Error => {
                        attributes([(ERROR_TYPE, json!(code_of(&result.output)))])
                    }
                    ToolResultKind::Denied => attributes([("lugos.tool.result", json!("denied"))]),
                    // Tool content is recorded as its `output` only, never its parts.
                    ToolResultKind::Value | ToolResultKind::Content if span => {
                        let output = self.redacted(&result.output, RedactWhere::ToolResult);
                        attributes([("gen_ai.tool.call.result", output)])
                    }
                    _ => Attributes::new(),
                };
                ops.push(self.end(&key, attributes, failed, now));
                ops
            }
            AgentEvent::Interrupt { .. } => {
                // A tool call waiting for approval is marked, its span still waiting for its result.
                for (_, waiting) in &mut self.pending {
                    waiting.attributes.insert("lugos.interrupted".to_owned(), json!(true));
                }
                Vec::new()
            }
            AgentEvent::RunFinished { stop_reason, output } => {
                let mut attributes = attributes([(STOP_REASON, json!(stop_reason))]);
                if let Some(output) = output.as_ref().filter(|_| span) {
                    let text = self.redacted(output, RedactWhere::Assistant);
                    attributes
                        .insert("gen_ai.output.messages".to_owned(), message("assistant", text));
                }
                self.end_all(attributes, None, now)
            }
            AgentEvent::RunError { error } => {
                let code = error.code.clone().unwrap_or_else(|| error.name.clone());
                self.end_all(Attributes::new(), Some(code), now)
            }
            _ => Vec::new(),
        }
    }

    fn start(&mut self, key: String, name: String, attributes: Attributes, at: u64) -> Vec<SpanOp> {
        let client = key.starts_with("chat:");
        self.open.push(key.clone());
        vec![SpanOp { key, op: OpKind::Start { name, client }, attributes, at }]
    }

    fn end(&mut self, key: &str, attributes: Attributes, failed: bool, at: u64) -> SpanOp {
        self.open.retain(|each| each != key);
        SpanOp { key: key.to_owned(), op: OpKind::End { failed }, attributes, at }
    }

    /// Ends every open span, the agent span last with the run's totals and `attributes`; a tool
    /// call still waiting for its result has its span started first, under the name it was given.
    fn end_all(&mut self, attributes: Attributes, error: Option<String>, at: u64) -> Vec<SpanOp> {
        let mut started = Vec::new();
        for (key, Pending { name, attributes, at }) in std::mem::take(&mut self.pending) {
            started.extend(self.start(key, format!("execute_tool {name}"), attributes, at));
        }
        let totals = [(INPUT_TOKENS, json!(self.tokens.0)), (OUTPUT_TOKENS, json!(self.tokens.1))];
        let ops = self.open.iter().rev().map(|key| {
            let mut own = Attributes::new();
            if key == "agent" {
                own.extend(self::attributes(totals.clone()));
                own.extend(attributes.clone());
            }
            if let Some(error) = &error {
                own.insert(ERROR_TYPE.to_owned(), json!(error));
            }
            let op = OpKind::End { failed: error.is_some() };
            SpanOp { key: key.clone(), op, attributes: own, at }
        });
        started.extend(ops);
        self.open.clear();
        self.chat = None;
        started
    }

    fn tool(&self, name: &str, call_id: &str) -> Attributes {
        let mut attributes = attributes([
            (OPERATION, json!("execute_tool")),
            ("gen_ai.tool.name", json!(name)),
            ("gen_ai.tool.call.id", json!(call_id)),
            ("gen_ai.tool.type", json!("function")),
        ]);
        attributes.extend(self.shared.clone());
        attributes
    }

    /// The run's input as a message of the conventions. A media part is a `blob` without its
    /// content, even for a URL, which may be signed: no payload or URL is recorded (ADR 0025 §7).
    fn user_message(&self, input: &RunInput) -> Value {
        let RunInput::Parts(parts) = input else {
            return message("user", self.redacted(&json!(input), RedactWhere::User));
        };
        let blob = |modality, mime_type| json!({ "type": "blob", "modality": modality, "mime_type": mime_type });
        let parts: Vec<Value> = parts
            .iter()
            .filter_map(|part| match part {
                UserPart::Text { text } => {
                    let content = self.redacted(&json!(text), RedactWhere::User);
                    Some(json!({ "type": "text", "content": content }))
                }
                UserPart::Image(image) => Some(blob("image", &image.media_type)),
                UserPart::File(file) => Some(blob("document", &file.media_type)),
                _ => None,
            })
            .collect();
        json!([{ "role": "user", "parts": parts }])
    }

    /// `value` with each string leaf passed to the caller's `redact`, keys kept; as is without one.
    fn redacted(&self, value: &Value, at: RedactWhere) -> Value {
        let Some(redact) = &self.redact else { return value.clone() };
        match value {
            Value::String(text) => Value::String(redact(text, at)),
            Value::Array(items) => items.iter().map(|item| self.redacted(item, at)).collect(),
            Value::Object(map) => {
                map.iter().map(|(key, leaf)| (key.clone(), self.redacted(leaf, at))).collect()
            }
            other => other.clone(),
        }
    }
}

/// A message of the conventions' JSON schema with one text part; JSON output as its text.
fn message(role: &str, content: Value) -> Value {
    let text = match content {
        Value::String(text) => text,
        other => json_text(&other),
    };
    json!([{ "role": role, "parts": [{ "type": "text", "content": text }] }])
}

/// `provider:model` splits on its first `:`; an id without one is both.
pub(crate) fn split(id: &str) -> (String, String) {
    let (provider, name) = id.split_once(':').unwrap_or((id, id));
    (provider.to_owned(), name.to_owned())
}

/// The code of a tool error `{ code, message }`: only codes are recorded, never messages.
pub(crate) fn code_of(output: &Value) -> String {
    output.get("code").and_then(Value::as_str).unwrap_or("_OTHER").to_owned()
}
