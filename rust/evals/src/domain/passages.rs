// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Reads retrieved passages from `tool.result` events through the citation shape
//! `{ abstain, passages }` (ADR 0004, section 3), so that evals needs no edge to rag.

use lugos_core::{AgentEvent, ToolResultKind};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A retrieved passage, as the retrieval tool returns it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    /// The passage's id.
    pub id: String,
    /// Its document's id.
    pub document_id: String,
    /// Its text.
    pub content: String,
    /// Its similarity to the query.
    pub similarity: f64,
    /// Where it comes from.
    pub source: Map<String, Value>,
}

/// An edited result `{ editedInput, output }` carries the tool's output in `output`.
fn unwrap_edited(output: &Value) -> &Value {
    match output.as_object() {
        Some(fields) if fields.contains_key("editedInput") => {
            fields.get("output").unwrap_or(output)
        }
        _ => output,
    }
}

/// Collects the passages of every value result of `tool`, or of any tool whose result has the
/// citation shape when `tool` is `None`. A truncated result, which may hide a passage, or a
/// malformed passage makes the passages unknown (`Err` with the reason), so that a hidden passage
/// can never pass.
pub(crate) fn retrieved_passages(
    events: &[AgentEvent],
    tool: Option<&str>,
) -> Result<Vec<Passage>, String> {
    let mut passages = Vec::new();
    for event in events {
        let AgentEvent::ToolResult { result } = event else { continue };
        if result.kind != ToolResultKind::Value || tool.is_some_and(|tool| result.name != tool) {
            continue;
        }
        let Some(output) = unwrap_edited(&result.output).as_object() else { continue };
        if output.get("truncated") == Some(&Value::Bool(true)) {
            return Err(format!("the result of tool {} was truncated", result.name));
        }
        let (Some(Value::Bool(_)), Some(Value::Array(list))) =
            (output.get("abstain"), output.get("passages"))
        else {
            continue;
        };
        for item in list {
            let passage = serde_json::from_value::<Passage>(item.clone())
                .map_err(|_| "a retrieved passage is malformed".to_owned())?;
            passages.push(passage);
        }
    }
    Ok(passages)
}
