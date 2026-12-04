// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Messages API events folded into stream parts (ADR 0012, section 3). Text deltas come out as
//! they arrive; a tool call and a thinking block (as provider data, with what came before it) at
//! their block's stop; `finish` at the end. Events this fold does not name are ignored.

use crate::mapping::errors::{ProviderError, ProviderErrorCode, error_from_envelope};
use crate::mapping::request::{JsonObject, text_of};
use crate::mapping::stream::Fold;
use crate::mapping::usage::{error_part, field, finish, invalid_json, reported_usage};
use lugos_core::{
    ModelStreamPart, ProviderData, ReportedUsage, ToolCall, UnifiedFinishReason as Unified,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

enum Block {
    Tool { id: String, name: String, json: String },
    Thinking(JsonObject),
}

/// The state of a Messages stream.
pub(crate) struct MessagesFold {
    /// The `source` of the provider data this stream yields: `messages/<name>`.
    source: String,
    /// The open tool and thinking blocks, by index.
    blocks: BTreeMap<i64, Block>,
    /// Whether text came out, and how many tool calls: where a thinking block stands.
    text: bool,
    calls: u64,
    usage: Option<ReportedUsage>,
    stop_reason: Option<String>,
    /// Whether `message_stop` arrived: what follows it is not read.
    done: bool,
}

impl MessagesFold {
    /// The state before a stream's first event, for provider data from `source`.
    pub(crate) fn new(source: String) -> Self {
        Self {
            source,
            blocks: BTreeMap::new(),
            text: false,
            calls: 0,
            usage: None,
            stop_reason: None,
            done: false,
        }
    }

    /// The parts a block's stop gives: a tool call, or a thinking block as provider data.
    fn stopped(&mut self, index: i64) -> Vec<ModelStreamPart> {
        match self.blocks.remove(&index) {
            Some(Block::Tool { id, name, json }) => {
                self.calls += 1;
                let input = if json.is_empty() { "{}".to_owned() } else { json };
                vec![ModelStreamPart::ToolCall(ToolCall { call_id: id, name, input })]
            }
            Some(Block::Thinking(item)) => {
                let data = json!({ "item": item, "text": self.text, "calls": self.calls });
                vec![ModelStreamPart::ProviderData(ProviderData {
                    source: self.source.clone(),
                    data,
                })]
            }
            None => Vec::new(),
        }
    }
}

/// The block a `content_block_start` opens, or `None` for a text or an unknown block.
fn block_of(value: &Value) -> Option<Block> {
    let item = value.as_object()?;
    match text_of(&value["type"]) {
        "tool_use" => Some(Block::Tool {
            id: text_of(&value["id"]).to_owned(),
            name: text_of(&value["name"]).to_owned(),
            json: String::new(),
        }),
        "thinking" | "redacted_thinking" => Some(Block::Thinking(item.clone())),
        _ => None,
    }
}

/// `block` with one delta applied: tool input, thinking text or signature; others ignored.
fn apply(block: &mut Block, delta: &Value) {
    match (block, text_of(&delta["type"])) {
        (Block::Tool { json, .. }, "input_json_delta") => {
            json.push_str(text_of(&delta["partial_json"]))
        }
        (Block::Thinking(item), kind @ ("thinking_delta" | "signature_delta")) => {
            let key = if kind == "thinking_delta" { "thinking" } else { "signature" };
            let joined = format!("{}{}", item.get(key).map_or("", text_of), text_of(&delta[key]));
            item.insert(key.to_owned(), json!(joined));
        }
        _ => {}
    }
}

fn count(value: &Value) -> u64 {
    value.as_u64().unwrap_or(0)
}

impl Fold for MessagesFold {
    fn read(&mut self, data: &str, status: u16) -> Vec<ModelStreamPart> {
        let Ok(event) = serde_json::from_str::<Value>(data) else {
            return vec![invalid_json(status)];
        };
        let index = event["index"].as_i64().unwrap_or(-1);
        match text_of(&event["type"]) {
            "message_start" => {
                let usage = &event["message"]["usage"];
                if usage.is_object() {
                    // Every input token read counts, from the cache or not; the cache counts are
                    // its subsets.
                    let (read, written) =
                        (&usage["cache_read_input_tokens"], &usage["cache_creation_input_tokens"]);
                    let input = json!(count(&usage["input_tokens"]) + count(written) + count(read));
                    if let Some(usage) =
                        reported_usage([&input, &Value::Null, read, written, &Value::Null])
                    {
                        self.usage = Some(usage);
                    }
                }
            }
            "content_block_start" => {
                if let Some(block) = block_of(&event["content_block"]) {
                    self.blocks.insert(index, block);
                }
            }
            "content_block_delta" => {
                let delta = &event["delta"];
                if delta["type"] == "text_delta" {
                    let piece = text_of(&delta["text"]);
                    if piece.is_empty() {
                        return Vec::new();
                    }
                    self.text = true;
                    return vec![ModelStreamPart::TextDelta { delta: piece.to_owned() }];
                }
                if let Some(block) = self.blocks.get_mut(&index) {
                    apply(block, delta);
                }
            }
            "content_block_stop" => return self.stopped(index),
            "message_delta" => {
                if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                    self.stop_reason = Some(reason.to_owned());
                }
                let output = field(&event["usage"], "output_tokens");
                if output.is_number() {
                    let usage = self.usage.unwrap_or_default();
                    let reasoning =
                        field(field(&event["usage"], "output_tokens_details"), "thinking_tokens");
                    let input = json!(usage.input_tokens.unwrap_or(0));
                    let kept = [usage.cached_input_tokens, usage.cache_write_input_tokens]
                        .map(|count| json!(count));
                    self.usage = reported_usage([&input, output, &kept[0], &kept[1], reasoning]);
                }
            }
            "message_stop" => self.done = true,
            "error" => {
                let error = error_from_envelope(status, &event).unwrap_or_else(|| {
                    ProviderError::new(
                        ProviderErrorCode::ProviderError,
                        status,
                        "The stream failed",
                    )
                });
                return vec![error_part(&error)];
            }
            _ => {}
        }
        Vec::new()
    }

    fn finished(&self) -> bool {
        self.done
    }

    /// `finish`, with the stop reason mapped and kept as `raw`, and the usage reported. Without
    /// `message_stop` the finish reason is `interrupted`.
    fn end(&mut self) -> Vec<ModelStreamPart> {
        let (unified, raw) = match self.stop_reason.take() {
            _ if !self.done => (Unified::Interrupted, None),
            None => (Unified::Other, None),
            Some(raw) => {
                let unified = match raw.as_str() {
                    "end_turn" | "stop_sequence" => Unified::Stop,
                    "tool_use" => Unified::ToolCalls,
                    "max_tokens" | "model_context_window_exceeded" => Unified::Length,
                    "refusal" => Unified::ContentFilter,
                    // The reply is unfinished: the core takes it as incomplete, never as the
                    // answer.
                    "pause_turn" => Unified::Interrupted,
                    _ => Unified::Other,
                };
                (unified, Some(raw))
            }
        };
        vec![finish(unified, raw, self.usage)]
    }
}
