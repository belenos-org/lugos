// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/check-a-form-and-its-answer.test.ts
//!
//! Task: check a form before showing it, and an answer before sending it, with the same rules the
//! desk and the `ask` tool apply: MCP's form request (`parse_elicitation`) and MCP's restricted form
//! schema (`check_elicitation`). A user interface, or a server that relays MCP elicitations, uses
//! them to refuse early.

use lugos_core::{Elicitation, JsonSchema};
use lugos_hitl::{AskToolOptions, ask_tool, check_elicitation, parse_elicitation};
use serde_json::{Value, json};

fn form(properties: Value, required: &[&str]) -> JsonSchema {
    let schema = json!({ "type": "object", "properties": properties, "required": required });
    serde_json::from_value(schema).expect("an object")
}

fn object(value: Value) -> JsonSchema {
    serde_json::from_value(value).expect("an object")
}

/// A form with one property of each kind MCP allows.
fn profile() -> JsonSchema {
    form(
        json!({
            "name": { "type": "string", "minLength": 2, "maxLength": 3 },
            "age": { "type": "integer", "minimum": 0, "maximum": 130 },
            "ratio": { "type": "number", "maximum": 1 },
            "ok": { "type": "boolean" },
            "born": { "type": "string", "format": "date" },
            "color": { "type": "string", "oneOf": [{ "const": "r", "title": "Red" }] },
            "size": { "type": "string", "enum": ["s", "m"], "enumNames": ["Small", "Medium"] },
            "tags": { "type": "array", "minItems": 1, "maxItems": 2, "items": { "type": "string", "enum": ["a", "b"] } },
            "topics": { "type": "array", "items": { "anyOf": [{ "const": "x", "title": "Ex" }] } },
        }),
        &["name"],
    )
}

/// given a form request from a model or an MCP server, when parseElicitation reads it, then a
/// valid request gives its message and form, without mode, and anything else gives issues
#[test]
fn a_form_request_parses_to_its_message_and_form() {
    let request =
        json!({ "mode": "form", "message": "Your profile?", "requestedSchema": profile() });
    let parsed: Result<Elicitation, Vec<String>> = parse_elicitation(&request);
    let expected = Elicitation { message: "Your profile?".to_owned(), requested_schema: profile() };
    assert_eq!(parsed, Ok(expected));
    let mut extra = request.clone();
    extra["content"] = json!({ "name": "Ana" });
    let mut url = request.clone();
    url["mode"] = json!("url");
    for refused in [
        json!("Your profile?"),
        json!({ "requestedSchema": profile() }),
        extra,
        url,
        json!({ "message": "Where?", "requestedSchema": form(json!({ "city": { "type": "object" } }), &[]) }),
    ] {
        let outcome = parse_elicitation(&refused);
        assert!(outcome.is_err_and(|issues| !issues.is_empty()), "{refused}");
    }
}

/// given the ask tool, when its input is checked before the tool call runs, then it applies the
/// same rule as parseElicitation
#[test]
fn the_ask_tool_checks_its_input_as_parse_elicitation() {
    let tool = ask_tool::<()>(AskToolOptions::default());
    let request =
        json!({ "mode": "form", "message": "Your profile?", "requestedSchema": profile() });
    assert_eq!(
        tool.validate(request),
        Ok(json!({ "message": "Your profile?", "requestedSchema": profile() }))
    );
    assert!(tool.validate(json!({ "requestedSchema": profile() })).is_err());
}

/// given answers that fit the form, when checkElicitation checks them, then it finds no issue;
/// string lengths count characters, not UTF-16 units
#[test]
fn answers_that_fit_have_no_issue() {
    assert_eq!(check_elicitation(&profile(), &json!({ "name": "Ana" })), Vec::<String>::new());
    assert_eq!(check_elicitation(&profile(), &json!({ "name": "😀😀" })), Vec::<String>::new());
    let full = json!({
        "name": "Ana", "age": 30, "ratio": 0.5, "ok": false, "born": "1990-04-01", "color": "r",
        "size": "m", "tags": ["a", "b"], "topics": ["x"],
    });
    assert_eq!(check_elicitation(&profile(), &full), Vec::<String>::new());
}

/// given an answer with %s, when checkElicitation checks it, then it lists an issue
#[test]
fn an_answer_that_does_not_fit_has_an_issue() {
    let answers = [
        ("not an object", json!(["Ana"])),
        ("a missing required property", json!({ "age": 1 })),
        ("an extra property", json!({ "name": "Ana", "city": "Paris" })),
        ("a string too short", json!({ "name": "A" })),
        ("a string too long", json!({ "name": "Anaïs" })),
        ("a number given as a string", json!({ "name": "Ana", "age": "30" })),
        ("a fractional integer", json!({ "name": "Ana", "age": 1.5 })),
        ("a number below its minimum", json!({ "name": "Ana", "age": -1 })),
        ("a number above its maximum", json!({ "name": "Ana", "ratio": 2 })),
        ("a string for a boolean", json!({ "name": "Ana", "ok": "true" })),
        ("a value outside the choices", json!({ "name": "Ana", "color": "g" })),
        ("a duplicate choice", json!({ "name": "Ana", "tags": ["a", "a"] })),
        ("too many choices", json!({ "name": "Ana", "tags": ["a", "b", "a"] })),
        ("too few choices", json!({ "name": "Ana", "tags": [] })),
        ("a choice that is not a string", json!({ "name": "Ana", "tags": [1] })),
    ];
    for (case, content) in answers {
        assert!(!check_elicitation(&profile(), &content).is_empty(), "{case}");
    }
}

/// given a form with %s, when checkElicitation checks any answer, then it lists an issue, as for
/// no MCP form
#[test]
fn a_form_outside_mcp_has_an_issue() {
    let mut schema = form(json!({}), &[]);
    schema.insert("$schema".to_owned(), json!(1));
    let forms = [
        ("a schema that is not an object form", object(json!({ "type": "array" }))),
        (
            "properties that are not an object",
            object(json!({ "type": "object", "properties": [] })),
        ),
        ("required naming no property", form(json!({ "a": { "type": "boolean" } }), &["b"])),
        ("a property that is not a schema", form(json!({ "a": "string" }), &[])),
        ("an unknown type", form(json!({ "a": { "type": "null" } }), &[])),
        ("a non-string title", form(json!({ "a": { "type": "boolean", "title": 1 } }), &[])),
        ("a negative minLength", form(json!({ "a": { "type": "string", "minLength": -1 } }), &[])),
        ("a non-numeric maximum", form(json!({ "a": { "type": "number", "maximum": "9" } }), &[])),
        ("an empty enum", form(json!({ "a": { "type": "string", "enum": [] } }), &[])),
        (
            "enumNames of another length",
            form(json!({ "a": { "type": "string", "enum": ["x"], "enumNames": [] } }), &[]),
        ),
        (
            "an untitled option",
            form(json!({ "a": { "type": "string", "oneOf": [{ "const": "x" }] } }), &[]),
        ),
        (
            "items with an extra key",
            form(json!({ "a": { "type": "array", "items": { "anyOf": [], "type": "x" } } }), &[]),
        ),
        (
            "items that are not an object",
            form(json!({ "a": { "type": "array", "items": "string" } }), &[]),
        ),
        (
            "items without type",
            form(json!({ "a": { "type": "array", "items": { "enum": ["x"] } } }), &[]),
        ),
        (
            "a default of the wrong type",
            form(json!({ "a": { "type": "boolean", "default": "yes" } }), &[]),
        ),
        ("a non-string $schema", schema),
    ];
    for (case, bad) in forms {
        assert!(!check_elicitation(&bad, &json!({})).is_empty(), "{case}");
    }
}
