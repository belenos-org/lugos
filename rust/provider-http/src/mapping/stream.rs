// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Server-sent chat-completion chunks folded into stream parts. Text deltas come out as they
//! arrive; tool calls, assembled by index (or by id when a server sends no index), and the finish
//! part come out at the end of the stream.

use crate::mapping::errors::error_from_envelope;
use crate::mapping::usage::{error_part, field, finish, invalid_json, reported_usage};
use lugos_core::{ModelStreamPart, ReportedUsage, ToolCall, UnifiedFinishReason as Unified};
use serde_json::Value;

/// A wire format's reading of a stream: a fold over each event's `data` field.
pub(crate) trait Fold: Send + 'static {
    /// Folds one `data` field; `status` is the HTTP status of the response being read.
    fn read(&mut self, data: &str, status: u16) -> Vec<ModelStreamPart>;
    /// Whether the stream has said all it will: the rest of the body is not read.
    fn finished(&self) -> bool;
    /// The parts that close the stream, `finish` last.
    fn end(&mut self) -> Vec<ModelStreamPart>;
}

struct PendingCall {
    index: u64,
    id: String,
    name: String,
    input: String,
}

/// The state of a chat stream.
#[derive(Default)]
pub(crate) struct ChatFold {
    calls: Vec<PendingCall>,
    finish_reason: Option<String>,
    usage: Option<ReportedUsage>,
    /// Whether `[DONE]` arrived.
    done: bool,
}

fn unified(raw: &str) -> Unified {
    match raw {
        "stop" => Unified::Stop,
        "length" => Unified::Length,
        "content_filter" => Unified::ContentFilter,
        "tool_calls" | "function_call" => Unified::ToolCalls,
        "error" => Unified::Error,
        _ => Unified::Other,
    }
}

fn usage_of(value: &Value) -> Option<ReportedUsage> {
    let prompt = field(value, "prompt_tokens_details");
    reported_usage([
        field(value, "prompt_tokens"),
        field(value, "completion_tokens"),
        field(prompt, "cached_tokens"),
        field(prompt, "cache_write_tokens"),
        field(field(value, "completion_tokens_details"), "reasoning_tokens"),
    ])
}

impl ChatFold {
    /// The pending call a fragment continues, if any. With an `index`, the call of that index.
    /// Without one, as some servers send: a new `id` starts a new call, and a fragment with
    /// neither continues the call started last.
    fn continued(&self, index: Option<u64>, id: &str) -> Option<usize> {
        match index {
            Some(index) => self.calls.iter().position(|call| call.index == index),
            None => {
                let last = self.calls.len().checked_sub(1)?;
                (id.is_empty() || id == self.calls[last].id).then_some(last)
            }
        }
    }

    fn merge_call(&mut self, fragment: &Value) {
        if !fragment.is_object() {
            return;
        }
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        let (id, index) = (text(&fragment["id"]), fragment["index"].as_u64());
        let function = &fragment["function"];
        match self.continued(index, &id) {
            Some(at) => {
                let call = &mut self.calls[at];
                if call.id.is_empty() {
                    call.id = id;
                }
                if call.name.is_empty() {
                    call.name = text(&function["name"]);
                }
                call.input.push_str(&text(&function["arguments"]));
            }
            None => {
                let next = self.calls.iter().map(|call| call.index + 1).max().unwrap_or(0);
                let (name, input) = (text(&function["name"]), text(&function["arguments"]));
                self.calls.push(PendingCall { index: index.unwrap_or(next), id, name, input });
            }
        }
    }
}

impl Fold for ChatFold {
    fn read(&mut self, data: &str, status: u16) -> Vec<ModelStreamPart> {
        if data.trim() == "[DONE]" {
            self.done = true;
            return Vec::new();
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            return vec![invalid_json(status)];
        };
        if let Some(failure) = error_from_envelope(status, &value) {
            return vec![error_part(&failure)];
        }
        let mut parts = Vec::new();
        if let Some(usage) = usage_of(&value["usage"]) {
            self.usage = Some(usage);
        }
        for choice in value["choices"].as_array().into_iter().flatten() {
            if !choice.is_object() || choice.get("index").is_some_and(|index| *index != 0) {
                continue;
            }
            let delta = &choice["delta"];
            if let Some(content) = delta["content"].as_str().filter(|text| !text.is_empty()) {
                parts.push(ModelStreamPart::TextDelta { delta: content.to_owned() });
            }
            for fragment in delta["tool_calls"].as_array().into_iter().flatten() {
                self.merge_call(fragment);
            }
            if let Some(reason) = choice["finish_reason"].as_str() {
                self.finish_reason = Some(reason.to_owned());
            }
        }
        parts
    }

    fn finished(&self) -> bool {
        self.done
    }

    /// Each tool call in index order, passed through as sent, then `finish`. Without a finish
    /// reason, the reason is `other` after `[DONE]`, `interrupted` without.
    fn end(&mut self) -> Vec<ModelStreamPart> {
        let mut calls = std::mem::take(&mut self.calls);
        calls.sort_by_key(|call| call.index);
        let mut parts: Vec<ModelStreamPart> = calls
            .into_iter()
            .map(|call| {
                ModelStreamPart::ToolCall(ToolCall {
                    call_id: call.id,
                    name: call.name,
                    input: call.input,
                })
            })
            .collect();
        let reason = match self.finish_reason.take() {
            Some(raw) => (unified(&raw), Some(raw)),
            None if self.done => (Unified::Other, None),
            None => (Unified::Interrupted, None),
        };
        parts.push(finish(reason.0, reason.1, self.usage));
        parts
    }
}
