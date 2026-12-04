// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the doubles
//! The doubles of lugos-core's own tests, as the reference's `test/support/scripted-model.ts`.

use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    FinishReason, IdGen, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage, ToolCall,
    UnifiedFinishReason,
};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

/// A model that streams its scripted turns, one per model call, and records each request.
pub struct ScriptedModel {
    turns: Vec<Vec<ModelStreamPart>>,
    /// The requests it received, in order.
    pub requests: Mutex<Vec<ModelRequest>>,
}

impl ScriptedModel {
    /// A model whose model calls stream `turns` in order.
    pub fn new(turns: Vec<Vec<ModelStreamPart>>) -> Self {
        Self {
            turns,
            requests: Mutex::new(Vec::new()),
        }
    }
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("the lock is not poisoned");
        let turn = self
            .turns
            .get(requests.len())
            .cloned()
            .expect("a scripted turn is left");
        requests.push(request);
        stream::iter(turn).boxed()
    }
}

/// A turn that streams `deltas`, then finishes with `stop` and the given usage.
pub fn text_turn(deltas: &[&str], input_tokens: u64, output_tokens: u64) -> Vec<ModelStreamPart> {
    let usage = ReportedUsage {
        input_tokens: Some(input_tokens),
        output_tokens: Some(output_tokens),
        ..ReportedUsage::default()
    };
    let mut parts: Vec<ModelStreamPart> = deltas
        .iter()
        .map(|delta| ModelStreamPart::TextDelta {
            delta: (*delta).to_owned(),
        })
        .collect();
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason {
            unified: UnifiedFinishReason::Stop,
            raw: None,
        },
        usage: Some(usage),
    });
    parts
}

/// Ids `id-1`, `id-2`, … in order.
#[derive(Default)]
pub struct SequentialIds(AtomicU64);

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!("id-{}", self.0.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

/// A turn that calls tools, `(call_id, name, input)`, then finishes with `tool-calls`, 10 input
/// and 5 output tokens.
pub fn tool_turn(calls: &[(&str, &str, &str)]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<ModelStreamPart> = calls
        .iter()
        .map(|(call_id, name, input)| {
            ModelStreamPart::ToolCall(ToolCall {
                call_id: (*call_id).to_owned(),
                name: (*name).to_owned(),
                input: (*input).to_owned(),
            })
        })
        .collect();
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason {
            unified: UnifiedFinishReason::ToolCalls,
            raw: None,
        },
        usage: Some(ReportedUsage {
            input_tokens: Some(10),
            output_tokens: Some(5),
            ..ReportedUsage::default()
        }),
    });
    parts
}

#[allow(dead_code)] // each test file uses a part of the shell
pub mod shell;
