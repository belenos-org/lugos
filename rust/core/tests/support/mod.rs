// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The doubles of lugos-core's own tests, as the reference's `test/support/scripted-model.ts`.

use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    FinishReason, IdGen, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage,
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
