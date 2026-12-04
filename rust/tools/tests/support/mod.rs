// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the helpers
//! The helpers of lugos-tools' acceptance tests: scripted turns and the event fixtures.

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, ModelStreamPart, RunHandle, RunResult, ToolResult};
use serde_json::{Value, json};

/// A turn that calls tools, `(call_id, name, input)`, then finishes with `tool-calls` and `usage`
/// when given.
pub fn call_turn(calls: &[(&str, &str, Value)], usage: Option<Value>) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> = calls
        .iter()
        .map(|(call_id, name, input)| {
            json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input.to_string() })
        })
        .collect();
    parts.push(finish("tool-calls", usage));
    parts.into_iter().map(part).collect()
}

/// A turn that streams `text`, then finishes with `stop` and `usage` when given.
pub fn text_turn(text: &str, usage: Option<Value>) -> Vec<ModelStreamPart> {
    let delta = json!({ "type": "text-delta", "delta": text });
    vec![part(delta), part(finish("stop", usage))]
}

fn finish(unified: &str, usage: Option<Value>) -> Value {
    let mut finish = json!({ "type": "finish", "finishReason": { "unified": unified } });
    if let Some(usage) = usage {
        finish["usage"] = usage;
    }
    finish
}

fn part(value: Value) -> ModelStreamPart {
    serde_json::from_value(value).expect("a stream part")
}

/// Every event of a run, in order.
pub fn collect(handle: RunHandle) -> Vec<AgentEvent> {
    block_on(handle.collect())
}

/// The tool results among `events`.
pub fn results_in(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

/// The lines a fixture compares: each event, then `{ result }`.
pub fn lines_of(events: &[AgentEvent]) -> Vec<Value> {
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": RunResult::from_events(events) }));
    lines
}

/// The expected lines of `conformance/fixtures/events/<name>.jsonl`, its header left out.
pub fn fixture(name: &str) -> Vec<Value> {
    let path =
        format!("{}/../../conformance/fixtures/events/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// A save port double, as the reference's in `agent-tool.test.ts`: it records each save, and loses
/// the one `kill` picks and every save after it.
pub struct Saves {
    journal: Vec<lugos_core::JournalEntry>,
    kill: Box<dyn Fn(&lugos_core::Save) -> bool + Send + Sync>,
    dead: std::sync::atomic::AtomicBool,
    saves: std::sync::Mutex<Vec<lugos_core::Save>>,
}

impl Saves {
    /// A double over `journal` that loses the save `kill` picks, and all after it.
    pub fn new(
        journal: Vec<lugos_core::JournalEntry>,
        kill: impl Fn(&lugos_core::Save) -> bool + Send + Sync + 'static,
    ) -> Self {
        let (dead, saves) =
            (std::sync::atomic::AtomicBool::new(false), std::sync::Mutex::default());
        Self { journal, kill: Box::new(kill), dead, saves }
    }

    /// The journal, then the entries saved since, by key.
    pub fn entries(&self) -> Vec<lugos_core::JournalEntry> {
        let mut entries = self.journal.clone();
        for save in self.saves.lock().expect("unpoisoned").iter() {
            if let lugos_core::Save::Begin { entry } | lugos_core::Save::Settle { entry } = save {
                match entries.iter_mut().find(|each| each.key == entry.key) {
                    Some(each) => *each = entry.clone(),
                    None => entries.push(entry.clone()),
                }
            }
        }
        entries
    }

    /// The state of the last checkpoint or interrupt saved.
    pub fn checkpoint(&self) -> Option<lugos_core::SerializedRunState> {
        self.saves.lock().expect("unpoisoned").iter().rev().find_map(|save| match save {
            lugos_core::Save::Checkpoint { state, .. } | lugos_core::Save::Interrupt { state } => {
                Some(state.clone())
            }
            _ => None,
        })
    }
}

impl lugos_core::SavePort for Saves {
    fn journal(&self) -> &[lugos_core::JournalEntry] {
        &self.journal
    }

    fn save(
        &self,
        save: lugos_core::Save,
    ) -> futures::future::BoxFuture<'_, Result<lugos_core::Written, lugos_core::BoxError>> {
        use futures::FutureExt;
        use std::sync::atomic::Ordering;
        let lost = self.dead.load(Ordering::SeqCst) || (self.kill)(&save);
        if lost {
            self.dead.store(true, Ordering::SeqCst);
            return futures::future::ready(Ok(lugos_core::Written::Lost)).boxed();
        }
        self.saves.lock().expect("unpoisoned").push(save);
        futures::future::ready(Ok(lugos_core::Written::Ok)).boxed()
    }
}
