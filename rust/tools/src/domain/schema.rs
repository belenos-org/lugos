// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A tool's input: the JSON Schema the model sees and the check of the parsed input, as the core's
//! structured output pairs a schema and its check (ADR 0004, section 2).

use lugos_core::{JsonSchema, OutputCheck};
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
    /// The JSON Schema the model sees, unchanged.
    pub schema: JsonSchema,
    /// The check of the parsed input.
    pub validate: InputCheck,
}

impl ToolInputSchema {
    /// An input whose JSON Schema is `schema` and whose parsed input `validate` checks; `Ok`
    /// accepts any JSON.
    pub fn new<F>(schema: JsonSchema, validate: F) -> Self
    where
        F: Fn(Value) -> Result<Value, Vec<String>> + Send + Sync + 'static,
    {
        Self { schema, validate: Arc::new(validate) }
    }
}
