// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! What `define_tool` reads as a type of the input's JSON Schema: only the `type` keyword of a
//! schema, never the data a schema holds.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, Effect, ToolContext, ToolOutput};
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde_json::{Value, json};

fn none(_: Value, _: ToolContext) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
    futures::future::ready(Ok(ToolOutput::Value(json!([])))).boxed()
}

/// given objects holding a `type` member as the data of `const`, `default`, `enum` and
/// `examples`, when the tool is defined, then it is accepted: data is not a schema
#[test]
fn data_with_a_type_member_is_not_a_schema() {
    let schema = json!({
        "type": "object",
        "properties": { "event": {
            "type": "object",
            "const": { "type": "meeting" },
            "default": { "type": "meeting" },
            "enum": [{ "type": "meeting" }],
            "examples": [{ "type": "meeting" }],
        } },
    });
    let input = ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok);
    let definition = ToolDefinition::new("plan", "Plans an event.", input, Effect::Read, none);
    assert!(define_tool(definition).is_ok());
}

/// given objects holding a `type` member as the value of `example` or of an annotation keyword the
/// schema adds, when the tool is defined, then it is accepted: only subschemas are schemas
#[test]
fn annotations_with_a_type_member_are_not_schemas() {
    let schema = json!({
        "type": "object",
        "properties": { "vehicle": {
            "type": "object",
            "example": { "type": "car" },
            "x-sample": { "type": "car" },
            "$comment": "kept",
        } },
    });
    let input = ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok);
    let definition = ToolDefinition::new("rent", "Rents a vehicle.", input, Effect::Read, none);
    assert!(define_tool(definition).is_ok());
}

/// given a `type` JSON Schema does not have in any subschema position, when the tool is defined,
/// then it is refused (divergence D-25)
#[test]
fn an_unknown_type_in_a_subschema_is_refused() {
    let date = json!({ "type": "date" });
    let positions = [
        json!({ "properties": { "when": date } }),
        json!({ "type": "object", "$defs": { "when": date } }),
        json!({ "type": "array", "items": date }),
        json!({ "type": "array", "prefixItems": [date] }),
        json!({ "anyOf": [{ "type": "string" }, date] }),
        json!({ "type": "object", "additionalProperties": date }),
        json!({ "not": { "allOf": [date] } }),
    ];
    for schema in positions {
        let input = ToolInputSchema::new(schema.clone(), Ok);
        let definition = ToolDefinition::new("plan", "Plans an event.", input, Effect::Read, none);
        assert!(define_tool(definition).is_err(), "accepted {schema}");
    }
}
