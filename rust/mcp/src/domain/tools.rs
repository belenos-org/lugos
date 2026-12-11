// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure rules of lugos-mcp: which names a listed tool may take (ADR 0010, section 2), which
//! effect its annotations give it (section 3), which `x-mcp-header` declarations its input schema
//! may hold (MCP 2026-07-28, SEP-2243), and what its result gives the model.

use super::errors::McpError;
use lugos_core::{Effect, ToolError, ToolErrorCode, ToolOutput};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

/// What the server declares about one of its tools: the caller's options decide on it.
#[derive(Debug, Clone, PartialEq, Default)]
#[non_exhaustive]
pub struct McpToolInfo {
    /// The tool's name on the server, without the prefix.
    pub name: String,
    /// Its title, if the server gives one.
    pub title: Option<String>,
    /// Its description, if the server gives one.
    pub description: Option<String>,
    /// The server's hints as it sent them (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
    /// `openWorldHint`, `title`), empty when it declares none: untrusted unless the caller trusts
    /// the server.
    pub annotations: Map<String, Value>,
}

impl McpToolInfo {
    /// The info of a listed tool, whose `name` is a string.
    pub(crate) fn of(tool: &Map<String, Value>) -> Self {
        let text = |key: &str| tool.get(key).and_then(Value::as_str).map(str::to_owned);
        Self {
            name: text("name").unwrap_or_default(),
            title: text("title"),
            description: text("description"),
            annotations: tool
                .get("annotations")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default(),
        }
    }
}

/// Refuses a name outside `^[a-zA-Z0-9_-]{1,64}$` or shared by two tools: lugos never rewrites a
/// name.
pub(crate) fn check_names<'a>(names: impl Iterator<Item = &'a str>) -> Result<(), McpError> {
    let mut seen = BTreeSet::new();
    for name in names {
        let allowed = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
        if name.is_empty() || name.len() > 64 || !name.chars().all(allowed) {
            return Err(McpError::config(format!(
                "MCP tool \"{name}\" does not match ^[a-zA-Z0-9_-]{{1,64}}$: drop it with include, or change the prefix"
            )));
        }
        if !seen.insert(name) {
            return Err(McpError::config(format!("MCP tool \"{name}\" is listed twice")));
        }
    }
    Ok(())
}

/// ADR 0010, section 3: the effect and idempotence a tool gets. Only a trusted server's hints
/// relax a safeguard; untrusted or absent hints give `External` and no idempotence. `pinned`, the
/// caller's `effects` entry, wins.
pub(crate) fn effect_of(
    info: &McpToolInfo,
    trusted: bool,
    pinned: Option<Effect>,
) -> (Effect, bool) {
    let hint = |key: &str| info.annotations.get(key).and_then(Value::as_bool);
    let read_only = hint("readOnlyHint") == Some(true);
    let declared = match (read_only, hint("openWorldHint")) {
        (true, _) => Effect::Read,
        (false, Some(false)) => Effect::Write,
        _ => Effect::External,
    };
    let effect = pinned.unwrap_or(if trusted { declared } else { Effect::External });
    (effect, trusted && !read_only && hint("idempotentHint") == Some(true))
}

/// Where an argument mirrored into a header sits in the arguments, and the header's name.
pub(crate) type Declaration = (Vec<String>, String);

/// Keywords whose subschemas a declaration may not sit under (SEP-2243).
const UNREACHABLE: [&str; 18] = [
    "items",
    "prefixItems",
    "contains",
    "additionalProperties",
    "unevaluatedProperties",
    "unevaluatedItems",
    "propertyNames",
    "patternProperties",
    "dependentSchemas",
    "oneOf",
    "anyOf",
    "allOf",
    "not",
    "if",
    "then",
    "else",
    "$defs",
    "definitions",
];

/// Of [`UNREACHABLE`], the keywords holding subschemas by name.
const BY_NAME: [&str; 4] = ["patternProperties", "dependentSchemas", "$defs", "definitions"];

/// The `x-mcp-header` declarations of an input schema, or `None` when one is invalid. A
/// declaration sits on a property reached through `properties` keys only, names a non-empty RFC
/// 9110 token unique without case, on a `string`, `integer` or `boolean` property. MCP says a
/// client must exclude a tool whose declarations break a rule, as the official SDK does.
pub(crate) fn header_declarations(schema: &Map<String, Value>) -> Option<Vec<Declaration>> {
    let mut found = Vec::new();
    let mut seen = BTreeSet::new();
    valid(schema, &[], true, &mut found, &mut seen).then_some(found)
}

fn valid(
    node: &Map<String, Value>,
    path: &[String],
    reachable: bool,
    found: &mut Vec<Declaration>,
    seen: &mut BTreeSet<String>,
) -> bool {
    if let Some(raw) = node.get("x-mcp-header") {
        let token = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c);
        let typed = node.get("type").and_then(Value::as_str);
        let Some(name) = raw.as_str().filter(|name| !name.is_empty() && name.chars().all(token))
        else {
            return false;
        };
        if !reachable
            || path.is_empty()
            || !matches!(typed, Some("string" | "integer" | "boolean"))
            || !seen.insert(name.to_ascii_lowercase())
        {
            return false;
        }
        found.push((path.to_vec(), name.to_owned()));
    }
    let mut child = |value: &Value, key: &str, reachable: bool| {
        let path = [path, &[key.to_owned()]].concat();
        value.as_object().is_none_or(|node| valid(node, &path, reachable, found, seen))
    };
    if let Some(properties) = node.get("properties").and_then(Value::as_object) {
        if !properties.iter().all(|(key, value)| child(value, key, reachable)) {
            return false;
        }
    }
    UNREACHABLE.iter().all(|keyword| match node.get(*keyword) {
        Some(Value::Array(branches)) => branches.iter().all(|branch| child(branch, keyword, false)),
        Some(Value::Object(named)) if BY_NAME.contains(keyword) => {
            named.values().all(|branch| child(branch, keyword, false))
        }
        Some(sub) => child(sub, keyword, false),
        None => true,
    })
}

/// A failed tool call, as a value for the model (ADR 0010, section 2).
pub(crate) fn failed(message: impl Into<String>) -> ToolOutput {
    ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, message))
}

/// The structured content, else the content array; an error carries the server's text.
pub(crate) fn output_of(result: &Map<String, Value>) -> ToolOutput {
    let blocks = result.get("content").and_then(Value::as_array).cloned().unwrap_or_default();
    if result.get("isError") != Some(&Value::Bool(true)) {
        return ToolOutput::Value(match result.get("structuredContent") {
            None | Some(Value::Null) => Value::Array(blocks),
            Some(structured) => structured.clone(),
        });
    }
    let texts: Vec<&str> = blocks.iter().filter_map(|block| block.get("text")?.as_str()).collect();
    let text = texts.join("\n");
    failed(if text.is_empty() { "the MCP tool reported an error".to_owned() } else { text })
}

/// Whether the protocol reserves `key` in `_meta`: `progressToken`, and every key whose prefix
/// (the dotted labels before a `/`) has `modelcontextprotocol` or `mcp` as its second label.
pub(crate) fn reserved(key: &str) -> bool {
    let Some((prefix, _)) = key.split_once('/') else { return key == "progressToken" };
    let labels: Vec<&str> = prefix.split('.').collect();
    labels.len() >= 2
        && !labels[0].is_empty()
        && matches!(labels[1], "modelcontextprotocol" | "mcp")
}
