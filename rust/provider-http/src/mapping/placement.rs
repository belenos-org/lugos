// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Where provider data goes back in an assistant message (ADR 0012, section 1). The core keeps
//! provider-data parts first; each records in its `data` what came before it in the reply
//! (`text`: whether text did, `calls`: how many tool calls), and the adapter puts its `item` back
//! after those base items: the text block, then the tool calls, in their order.

use crate::mapping::request::{JsonObject, parts};
use serde_json::Value;

/// `text` (the text item, if any) then `calls`, with the items of `source`'s provider data in
/// `message` put back where they stood. `rebuild` returns the item to send, or `None` to skip one
/// whose shape is not this format's. Stable: items placed at the same point keep their order.
pub(crate) fn with_provider_data(
    message: &Value,
    source: &str,
    text: Vec<Value>,
    calls: Vec<Value>,
    rebuild: impl Fn(&JsonObject) -> Option<Value>,
) -> Vec<Value> {
    let (texts, count) = (text.len(), calls.len());
    let placed = parts(message, "provider-data")
        .filter(|part| part["source"] == source)
        .filter_map(|part| {
            let data = part["data"].as_object()?;
            let sent = rebuild(data.get("item")?.as_object()?)?;
            let calls = data.get("calls").and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as usize;
            let after = if data.get("text") == Some(&Value::Bool(true)) { texts } else { 0 };
            Some((2 * (after + calls.min(count)) + 1, sent))
        });
    let base = text.into_iter().chain(calls).enumerate().map(|(index, item)| (2 * index + 2, item));
    let mut items: Vec<(usize, Value)> = base.chain(placed).collect();
    items.sort_by_key(|(key, _)| *key);
    items.into_iter().map(|(_, item)| item).collect()
}
