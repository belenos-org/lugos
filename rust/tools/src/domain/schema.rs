// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A tool's input: the JSON Schema the model sees and the check of the parsed input, as the core's
//! structured output pairs a schema and its check (ADR 0004, section 2).

use lugos_core::OutputCheck;
use serde_json::Value;
use std::sync::Arc;

/// Checks a parsed input: the value the tool runs with, or the issues sent back to the model.
pub type InputCheck = Arc<dyn Fn(Value) -> Result<Value, Vec<String>> + Send + Sync>;

/// Checks a tool's returned value, possibly asynchronously: the value the model receives, or the
/// issues that make it `output_invalid`. An error fails the tool call.
pub type ToolValidator = OutputCheck;

/// A tool's input: the JSON Schema the model sees (lugos ships no JSON Schema validator) and the
/// check of the parsed input.
#[derive(Clone)]
pub struct ToolInputSchema {
    /// The JSON Schema the model sees, unchanged; `define_tool` refuses one that is not a JSON
    /// object.
    pub schema: Value,
    /// The check of the parsed input.
    pub validate: InputCheck,
}

impl ToolInputSchema {
    /// An input whose JSON Schema is `schema` (a JSON object, or a `Value` read from a file) and
    /// whose parsed input `validate` checks; `Ok` accepts any JSON.
    pub fn new<F>(schema: impl Into<Value>, validate: F) -> Self
    where
        F: Fn(Value) -> Result<Value, Vec<String>> + Send + Sync + 'static,
    {
        Self { schema: schema.into(), validate: Arc::new(validate) }
    }
}

/// The JSON Schema types; any other `type`, such as `date`, has no JSON form.
const JSON_TYPES: [&str; 7] = ["array", "boolean", "integer", "null", "number", "object", "string"];

/// The first `type` of `schema` or of its subschemas that JSON Schema does not have. The values of
/// `const`, `default`, `enum` and `examples` are data, not schemas.
pub(crate) fn unknown_type(schema: &Value) -> Option<&str> {
    match schema {
        Value::Object(map) => map.iter().find_map(|(key, value)| match (key.as_str(), value) {
            ("const" | "default" | "enum" | "examples", _) => None,
            ("type", Value::String(name)) => {
                (!JSON_TYPES.contains(&name.as_str())).then_some(name.as_str())
            }
            _ => unknown_type(value),
        }),
        Value::Array(items) => items.iter().find_map(unknown_type),
        _ => None,
    }
}
