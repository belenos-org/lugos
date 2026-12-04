// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The `ask` tool (ADR 0007, section 4): the model asks the user a question with an MCP form;
//! the run interrupts, and a resume with the user's answer runs the tool.

use crate::domain::elicitation::{check_elicitation, parse_elicitation};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, Effect, Elicitation, Tool, ToolContext, ToolError, ToolErrorCode, ToolOutput,
    ToolSpec,
};
use serde_json::{Value, json};
use std::sync::Arc;

const DESCRIPTION: &str = "Asks the user for information with a form and waits for the answer. `requestedSchema` is a flat object schema whose properties are each a string (optional `format`: email, uri, date or date-time), a number, an integer, a boolean, or a single- or multi-select enum. A `default` pre-fills the form the user reviews. Never ask for passwords, API keys, access tokens or payment credentials.";

/// The options of [`ask_tool`]: start from `AskToolOptions::default()` and assign fields.
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct AskToolOptions {
    /// The tool's name; `ask` by default.
    pub name: String,
    /// What the model reads; by default, it describes MCP's form and warns against asking for
    /// secrets.
    pub description: String,
}

impl Default for AskToolOptions {
    fn default() -> Self {
        Self { name: "ask".to_owned(), description: DESCRIPTION.to_owned() }
    }
}

struct AskTool(AskToolOptions);

impl<C> Tool<C> for AskTool {
    fn spec(&self) -> ToolSpec {
        let schema = json!({
            "type": "object",
            "properties": {
                "mode": { "const": "form" },
                "message": { "type": "string", "description": "What to ask, shown to the user." },
                "requestedSchema": {
                    "type": "object",
                    "properties": {
                        "$schema": { "type": "string" },
                        "type": { "const": "object" },
                        "properties": { "type": "object", "additionalProperties": { "type": "object" } },
                        "required": { "type": "array", "items": { "type": "string" } },
                    },
                    "required": ["type", "properties"],
                    "additionalProperties": false,
                },
            },
            "required": ["message", "requestedSchema"],
            "additionalProperties": false,
        });
        let input_schema = schema.as_object().cloned().unwrap_or_default();
        ToolSpec {
            name: self.0.name.clone(),
            description: self.0.description.clone(),
            input_schema,
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        let Elicitation { message, requested_schema } = parse_elicitation(&input)?;
        Ok(json!({ "message": message, "requestedSchema": requested_schema }))
    }

    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        parse_elicitation(input).ok()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let schema = input.get("requestedSchema").and_then(Value::as_object);
        let issues = match (&ctx.answer, schema) {
            (Some(answer), Some(schema)) => check_elicitation(schema, answer),
            _ => vec!["no answer".to_owned()],
        };
        let output = if issues.is_empty() {
            ToolOutput::Value(json!({ "action": "accept", "content": ctx.answer }))
        } else {
            let message = format!("Invalid answer: {}", issues.join("; "));
            ToolOutput::Error(ToolError::new(ToolErrorCode::InputInvalid, message))
        };
        future::ready(Ok(output)).boxed()
    }
}

/// A tool that asks the user a question: its input is MCP's form request `{ mode?: "form",
/// message, requestedSchema }`, checked as [`parse_elicitation`] does, and a call always
/// interrupts with that elicitation. Resumed with an accepted answer that its form accepts, it
/// returns MCP's `{ "action": "accept", "content" }`; any other answer is an `input_invalid`
/// result. Its effect is `read`.
#[must_use]
pub fn ask_tool<C: 'static>(options: AskToolOptions) -> Arc<dyn Tool<C>> {
    Arc::new(AskTool(options))
}
