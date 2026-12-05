// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What the grounding guard decides from (ADR 0006, section 8): the passage ids a run retrieved,
//! read from the tool messages of its transcript, and the cited ids that are not among them.

use lugos_core::{Message, ToolPart};
use serde_json::Value;
use std::collections::BTreeSet;

/// An edited result `{ editedInput, output }` carries the tool's output in `output`.
fn unwrap_edited(output: &Value) -> &Value {
    match output.as_object() {
        Some(object) if object.contains_key("editedInput") => {
            object.get("output").unwrap_or(output)
        }
        _ => output,
    }
}

/// The ids of the passages of one result, when it has the citation shape `{ abstain, passages }`.
fn passage_ids(output: &Value) -> Vec<String> {
    let result = unwrap_edited(output);
    if !result.get("abstain").is_some_and(Value::is_boolean) {
        return Vec::new();
    }
    let passages = result.get("passages").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    passages
        .iter()
        .filter_map(|passage| passage.as_object()?.get("id")?.as_str().map(str::to_owned))
        .collect()
}

/// The ids of the passages that the results of `tool` returned in `messages`. A result without
/// the citation shape, such as a truncated one, an error or a denial, retrieves nothing.
pub(crate) fn retrieved_ids(messages: &[Message], tool: &str) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for message in messages {
        let Message::Tool { content } = message else { continue };
        for part in content {
            let ToolPart::ToolResult(result) = part else { continue };
            if result.name == tool {
                ids.extend(passage_ids(&result.output));
            }
        }
    }
    ids
}

/// The distinct cited ids that were not retrieved, in the order they are first cited.
pub(crate) fn ungrounded(cited: Vec<String>, retrieved: &BTreeSet<String>) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for id in cited {
        if !retrieved.contains(&id) && !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// The default guidance: it names the ungrounded ids, quoted as JSON strings.
pub(crate) fn grounding_feedback(ids: &[String], tool: &str) -> String {
    let quoted: Vec<String> = ids.iter().map(|id| Value::from(id.as_str()).to_string()).collect();
    format!(
        "Your reply cites passage ids that no {tool} result returned in this run: {}. Cite only passage ids from an earlier {tool} result, or abstain.",
        quoted.join(", ")
    )
}
