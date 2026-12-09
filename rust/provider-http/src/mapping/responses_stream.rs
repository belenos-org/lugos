// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Open Responses 2026-04-24 events folded into stream parts (ADR 0011, section 3). Text deltas
//! come out as they arrive; function calls and the finish part at the end of the stream. Every
//! event this fold does not name is ignored, and only a terminal event is required. A reasoning
//! item with encrypted content, or with raw reasoning text when the model asks for it, becomes
//! provider data when it is done (ADR 0012, section 3b and its amendment of 2 Dec).

use crate::mapping::errors::{ProviderError, ProviderErrorCode, error_from_envelope};
use crate::mapping::request::{JsonObject, text_of};
use crate::mapping::stream::Fold;
use crate::mapping::usage::{error_part, field, finish, invalid_json, reported_usage};
use lugos_core::{
    ModelStreamPart, ProviderData, ReportedUsage, ToolCall, UnifiedFinishReason as Unified,
};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Clone)]
struct Call {
    index: i64,
    call_id: String,
    name: String,
    input: String,
}

/// The end the terminal event gave: its finish reason, usage and output items.
struct Terminal {
    unified: Unified,
    raw: Option<String>,
    usage: Option<ReportedUsage>,
    output: Vec<Value>,
}

/// The state of an Open Responses stream.
pub(crate) struct ResponsesFold {
    /// The `source` of the provider data this stream yields: `open-responses/<name>`.
    source: String,
    reasoning_text: bool,
    calls: Vec<Call>,
    /// The `output_index` of the first message item, once one arrived.
    message: Option<i64>,
    terminal: Option<Terminal>,
}

impl ResponsesFold {
    /// The state before a stream's first event, for provider data from `source`.
    pub(crate) fn new(source: String, reasoning_text: bool) -> Self {
        Self { source, reasoning_text, calls: Vec::new(), message: None, terminal: None }
    }

    /// The provider-data part of a done reasoning item worth keeping, with what came before it:
    /// whether a message item did, and how many function calls.
    fn reasoning_of(&self, index: i64, item: &Value) -> Option<ModelStreamPart> {
        if item["type"] != "reasoning" {
            return None;
        }
        let kept = reasoning_item(item.as_object()?, self.reasoning_text)?;
        let text = self.message.is_some_and(|message| message < index);
        let calls = self.calls.iter().filter(|call| call.index < index).count();
        let data = json!({ "item": kept, "text": text, "calls": calls });
        Some(ModelStreamPart::ProviderData(ProviderData { source: self.source.clone(), data }))
    }

    /// The calls with `call` in place of the one at its `output_index`, or added. An item without
    /// `arguments` keeps the arguments its deltas built.
    fn upsert(&mut self, mut call: Call, item: &Value) {
        match self.calls.iter_mut().find(|other| other.index == call.index) {
            None => self.calls.push(call),
            Some(found) => {
                if !item["arguments"].is_string() {
                    call.input = std::mem::take(&mut found.input);
                }
                *found = call;
            }
        }
    }
}

/// A reasoning item as kept and sent back; raw `reasoning_text` only with `reasoning_text`.
pub(crate) fn reasoning_item(item: &JsonObject, reasoning_text: bool) -> Option<Value> {
    let encrypted = item.get("encrypted_content").and_then(Value::as_str);
    let raw = if reasoning_text { item.get("content").and_then(Value::as_array) } else { None };
    let content: Vec<Value> = raw
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "reasoning_text" && part["text"].is_string())
        .map(|part| json!({ "type": "reasoning_text", "text": part["text"] }))
        .collect();
    if encrypted.is_none() && content.is_empty() {
        return None;
    }
    let summary =
        item.get("summary").filter(|summary| summary.is_array()).cloned().unwrap_or(json!([]));
    let mut kept = json!({ "type": "reasoning", "summary": summary });
    if let Some(encrypted) = encrypted {
        kept["encrypted_content"] = json!(encrypted);
    }
    if !content.is_empty() {
        kept["content"] = json!(content);
    }
    Some(kept)
}

/// A `function_call` item as a call at `index`, or `None` for any other item.
fn call_of(index: i64, item: &Value) -> Option<Call> {
    (item["type"] == "function_call").then(|| Call {
        index,
        call_id: text_of(&item["call_id"]).to_owned(),
        name: text_of(&item["name"]).to_owned(),
        input: text_of(&item["arguments"]).to_owned(),
    })
}

/// The usage of a terminal response. `cache_write_tokens` is outside the pinned 2026-04-24 schema
/// excerpt, but servers send it (live-m7), so it is read as the chat format reads it (lugos-29d).
fn usage_of(value: &Value) -> Option<ReportedUsage> {
    let details = field(value, "input_tokens_details");
    reported_usage([
        field(value, "input_tokens"),
        field(value, "output_tokens"),
        field(details, "cached_tokens"),
        field(details, "cache_write_tokens"),
        field(field(value, "output_tokens_details"), "reasoning_tokens"),
    ])
}

fn terminal_of(completed: bool, response: &Value) -> Terminal {
    let reason = if completed {
        Some("completed")
    } else {
        response["incomplete_details"]["reason"].as_str()
    };
    let unified = match reason {
        Some("completed") if completed => Unified::Stop,
        Some("max_output_tokens") => Unified::Length,
        Some("content_filter") => Unified::ContentFilter,
        _ => Unified::Other,
    };
    let output = response["output"].as_array().cloned().unwrap_or_default();
    Terminal {
        unified,
        raw: reason.map(str::to_owned),
        usage: usage_of(&response["usage"]),
        output,
    }
}

impl Fold for ResponsesFold {
    fn read(&mut self, data: &str, status: u16) -> Vec<ModelStreamPart> {
        if data.trim() == "[DONE]" {
            return Vec::new();
        }
        let Ok(event) = serde_json::from_str::<Value>(data) else {
            return vec![invalid_json(status)];
        };
        let response =
            if event["response"].is_object() { &event["response"] } else { &Value::Null };
        let index = event["output_index"].as_i64().unwrap_or(-1);
        let item = &event["item"];
        match text_of(&event["type"]) {
            "response.output_text.delta" => match event["delta"].as_str() {
                Some(delta) if !delta.is_empty() => {
                    vec![ModelStreamPart::TextDelta { delta: delta.to_owned() }]
                }
                _ => Vec::new(),
            },
            kind @ ("response.output_item.added" | "response.output_item.done") => {
                if let Some(call) = call_of(index, item) {
                    self.upsert(call, item);
                }
                if item["type"] == "message" && self.message.is_none() {
                    self.message = Some(index);
                }
                let done = kind == "response.output_item.done";
                done.then(|| self.reasoning_of(index, item)).flatten().into_iter().collect()
            }
            "response.function_call_arguments.delta" => {
                // Matched by `output_index`, which every delta carries: item ids may be empty.
                for call in self.calls.iter_mut().filter(|call| call.index == index) {
                    call.input.push_str(text_of(&event["delta"]));
                }
                Vec::new()
            }
            kind @ ("response.completed" | "response.incomplete") => {
                self.terminal = Some(terminal_of(kind == "response.completed", response));
                Vec::new()
            }
            kind @ ("error" | "response.failed") => {
                let envelope = if kind == "error" {
                    event.clone()
                } else {
                    json!({ "error": response["error"] })
                };
                let error = error_from_envelope(status, &envelope).unwrap_or_else(|| {
                    ProviderError::new(
                        ProviderErrorCode::ProviderError,
                        status,
                        "The response failed",
                    )
                });
                vec![error_part(&error)]
            }
            _ => Vec::new(),
        }
    }

    fn finished(&self) -> bool {
        self.terminal.is_some()
    }

    /// Each streamed function call in `output_index` order, then the terminal output's calls
    /// that no streamed item carried, then `finish`. Without a terminal event, the finish reason
    /// is `interrupted`; after `response.completed`, it is `tool-calls` when any tool-call part
    /// was emitted.
    fn end(&mut self) -> Vec<ModelStreamPart> {
        let mut calls = std::mem::take(&mut self.calls);
        calls.sort_by_key(|call| call.index);
        let known: HashSet<String> = calls.iter().map(|call| call.call_id.clone()).collect();
        let terminal = self.terminal.take();
        let output = terminal.as_ref().map_or(&[][..], |terminal| terminal.output.as_slice());
        let late = output.iter().zip(0..).filter_map(|(item, index)| call_of(index, item));
        calls.extend(late.filter(|call| !known.contains(&call.call_id)).collect::<Vec<_>>());
        let any = !calls.is_empty();
        let mut parts: Vec<ModelStreamPart> = calls
            .into_iter()
            .map(|call| {
                ModelStreamPart::ToolCall(ToolCall {
                    call_id: call.call_id,
                    name: call.name,
                    input: call.input,
                })
            })
            .collect();
        parts.push(match terminal {
            None => finish(Unified::Interrupted, None, None),
            Some(Terminal { unified: Unified::Stop, raw, usage, .. }) if any => {
                finish(Unified::ToolCalls, raw, usage)
            }
            Some(Terminal { unified, raw, usage, .. }) => finish(unified, raw, usage),
        });
        parts
    }
}
