// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! MCP 2026-07-28 form elicitation (ADR 0007, section 4): the `ask` tool's input, a form schema
//! with exactly MCP's primitive and enum schemas, and the answers a form accepts.

use lugos_core::{Elicitation, JsonSchema};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    String,
    Number,
    Integer,
    Boolean,
    Single,
    Multi,
}

struct Property<'a> {
    kind: Kind,
    schema: &'a Map<String, Value>,
    allowed: Vec<String>,
}

struct Form<'a> {
    properties: BTreeMap<&'a str, Property<'a>>,
    required: Vec<&'a str>,
}

const FORMATS: [&str; 4] = ["email", "uri", "date", "date-time"];
const COMMON: [&str; 4] = ["type", "title", "description", "default"];

/// The `ask` tool's input: MCP's `ElicitRequestFormParams`, and no other key.
///
/// # Errors
///
/// The issues of an input that is not one: not an object, an unknown key, a `mode` other than
/// `"form"`, a `message` that is not a string, or a `requestedSchema` outside MCP's form schema.
pub fn parse_elicitation(input: &Value) -> Result<Elicitation, Vec<String>> {
    let Some(input) = input.as_object() else {
        return Err(vec!["the input must be an object".to_owned()]);
    };
    let mut issues = extra_keys("the input", input, &["mode", "message", "requestedSchema"]);
    if input.get("mode").is_some_and(|mode| mode != "form") {
        issues.push("mode must be \"form\"".to_owned());
    }
    let message = input.get("message").and_then(Value::as_str);
    if message.is_none() {
        issues.push("message must be a string".to_owned());
    }
    let schema = input.get("requestedSchema").unwrap_or(&Value::Null);
    if let Err(more) = parse_form(schema) {
        issues.extend(more);
    }
    match (message, schema.as_object()) {
        (Some(message), Some(schema)) if issues.is_empty() => {
            Ok(Elicitation { message: message.to_owned(), requested_schema: schema.clone() })
        }
        _ => Err(issues),
    }
}

/// The issues of an answer's `content` against a form's `requestedSchema`; none when it fits.
/// `content` holds only the form's properties, every required one, each value of its schema's
/// type with no coercion. String lengths count code points; `format` is not checked. A schema
/// outside MCP's form schema gives its own issues, whatever the answer.
#[must_use]
pub fn check_elicitation(schema: &JsonSchema, content: &Value) -> Vec<String> {
    let schema = Value::Object(schema.clone());
    let form = match parse_form(&schema) {
        Ok(form) => form,
        Err(issues) => return issues,
    };
    let Some(content) = content.as_object() else {
        return vec!["content must be an object".to_owned()];
    };
    let mut issues: Vec<String> = form
        .required
        .iter()
        .filter(|key| !content.contains_key(**key))
        .map(|key| format!("{key} is required"))
        .collect();
    for (key, value) in content {
        let issue = match form.properties.get(key.as_str()) {
            Some(property) => value_issue(key, property, value),
            None => Some(format!("{key} is not asked")),
        };
        issues.extend(issue);
    }
    issues
}

fn parse_form(schema: &Value) -> Result<Form<'_>, Vec<String>> {
    let Some(schema) = schema.as_object() else {
        return Err(vec!["requestedSchema must be an object".to_owned()]);
    };
    let mut issues =
        extra_keys("requestedSchema", schema, &["$schema", "type", "properties", "required"]);
    if schema.get("type").is_none_or(|kind| kind != "object") {
        issues.push("requestedSchema.type must be \"object\"".to_owned());
    }
    if !optional(schema.get("$schema"), Expect::String) {
        issues.push("requestedSchema.$schema must be a string".to_owned());
    }
    let Some(given) = schema.get("properties").and_then(Value::as_object) else {
        issues.push("requestedSchema.properties is missing".to_owned());
        return Err(issues);
    };
    let mut properties = BTreeMap::new();
    for (key, value) in given {
        match parse_property(key, value) {
            Ok(property) => {
                properties.insert(key.as_str(), property);
            }
            Err(more) => issues.extend(more),
        }
    }
    let required = match schema.get("required") {
        None => Some([].as_slice()),
        Some(required) => required.as_array().map(Vec::as_slice),
    };
    let required: Option<Vec<&str>> =
        required.and_then(|items| items.iter().map(Value::as_str).collect());
    match required {
        Some(required) if required.iter().all(|key| given.contains_key(*key)) => {
            if issues.is_empty() { Ok(Form { properties, required }) } else { Err(issues) }
        }
        _ => {
            issues.push("requestedSchema.required must name properties".to_owned());
            Err(issues)
        }
    }
}

fn parse_property<'a>(key: &str, schema: &'a Value) -> Result<Property<'a>, Vec<String>> {
    let Some(schema) = schema.as_object() else {
        return Err(vec![format!("{key} must be a schema")]);
    };
    let Some(kind) = kind_of(schema) else {
        return Err(vec![format!("{key} is not an MCP primitive or enum schema")]);
    };
    let mut allowed_keys = COMMON.to_vec();
    allowed_keys.extend(keywords(kind, schema));
    let mut issues = extra_keys(key, schema, &allowed_keys);
    if !optional(schema.get("title"), Expect::String)
        || !optional(schema.get("description"), Expect::String)
    {
        issues.push(format!("{key}'s title and description must be strings"));
    }
    let counts: &[&str] = match kind {
        Kind::String => &["minLength", "maxLength"],
        Kind::Multi => &["minItems", "maxItems"],
        _ => &[],
    };
    for name in counts {
        if !optional(schema.get(*name), Expect::Count) {
            issues.push(format!("{key}.{name} must be a count"));
        }
    }
    if kind == Kind::String
        && schema.get("format").is_some_and(|format| !FORMATS.iter().any(|known| format == known))
    {
        issues.push(format!("{key}.format must be one of {}", FORMATS.join(", ")));
    }
    if (kind == Kind::Number || kind == Kind::Integer)
        && (!optional(schema.get("minimum"), Expect::Number)
            || !optional(schema.get("maximum"), Expect::Number))
    {
        issues.push(format!("{key}'s minimum and maximum must be numbers"));
    }
    let allowed = match kind {
        Kind::Single | Kind::Multi => choices(kind, schema),
        _ => Some(Vec::new()),
    };
    let Some(allowed) = allowed else {
        issues.push(format!("{key} must list its choices"));
        return Err(issues);
    };
    let property = Property { kind, schema, allowed };
    if let Some(default) = schema.get("default") {
        issues.extend(value_issue(&format!("{key}.default"), &property, default));
    }
    if issues.is_empty() { Ok(property) } else { Err(issues) }
}

fn kind_of(schema: &Map<String, Value>) -> Option<Kind> {
    match schema.get("type").and_then(Value::as_str)? {
        "string" if schema.contains_key("enum") || schema.contains_key("oneOf") => {
            Some(Kind::Single)
        }
        "string" => Some(Kind::String),
        "array" => Some(Kind::Multi),
        "number" => Some(Kind::Number),
        "integer" => Some(Kind::Integer),
        "boolean" => Some(Kind::Boolean),
        _ => None,
    }
}

fn keywords(kind: Kind, schema: &Map<String, Value>) -> Vec<&'static str> {
    match kind {
        Kind::String => vec!["minLength", "maxLength", "format"],
        Kind::Number | Kind::Integer => vec!["minimum", "maximum"],
        Kind::Single if schema.contains_key("enum") => vec!["enum", "enumNames"],
        Kind::Single => vec!["oneOf"],
        Kind::Multi => vec!["minItems", "maxItems", "items"],
        Kind::Boolean => Vec::new(),
    }
}

/// The values a select allows, or `None` when its choices are malformed.
fn choices(kind: Kind, schema: &Map<String, Value>) -> Option<Vec<String>> {
    if kind == Kind::Single {
        let Some(values) = schema.get("enum") else {
            return titled(schema.get("oneOf"));
        };
        let values = strings(values).filter(|values| !values.is_empty())?;
        let named = schema
            .get("enumNames")
            .is_none_or(|names| strings(names).is_some_and(|names| names.len() == values.len()));
        return named.then_some(values);
    }
    let items = schema.get("items")?.as_object()?;
    if items.contains_key("anyOf") {
        return if items.len() == 1 { titled(items.get("anyOf")) } else { None };
    }
    let exact = items.len() == 2 && items.get("type").is_some_and(|kind| kind == "string");
    let values = strings(items.get("enum")?).filter(|values| !values.is_empty())?;
    exact.then_some(values)
}

/// The `const` values of titled options `{ const, title }`, or `None` when malformed.
fn titled(options: Option<&Value>) -> Option<Vec<String>> {
    let options = options?.as_array().filter(|options| !options.is_empty())?;
    options
        .iter()
        .map(|option| {
            let option = option.as_object().filter(|option| option.len() == 2)?;
            option.get("title")?.as_str()?;
            option.get("const")?.as_str().map(str::to_owned)
        })
        .collect()
}

fn value_issue(key: &str, property: &Property<'_>, value: &Value) -> Option<String> {
    let Property { kind, schema, allowed } = property;
    let fits = match kind {
        Kind::String => value.as_str().is_some_and(|text| {
            within(text.chars().count() as f64, schema.get("minLength"), schema.get("maxLength"))
        }),
        Kind::Number | Kind::Integer => value.as_f64().is_some_and(|number| {
            (*kind == Kind::Number || number.fract() == 0.0)
                && within(number, schema.get("minimum"), schema.get("maximum"))
        }),
        Kind::Boolean => value.is_boolean(),
        Kind::Single => value.as_str().is_some_and(|choice| allowed.iter().any(|a| a == choice)),
        Kind::Multi => strings(value).is_some_and(|items| {
            let distinct: BTreeSet<_> = items.iter().collect();
            items.iter().all(|item| allowed.contains(item))
                && distinct.len() == items.len()
                && within(items.len() as f64, schema.get("minItems"), schema.get("maxItems"))
        }),
    };
    if fits {
        return None;
    }
    Some(match kind {
        Kind::String => format!("{key} must be a string within the length bounds"),
        Kind::Number => format!("{key} must be a number within the bounds"),
        Kind::Integer => format!("{key} must be an integer within the bounds"),
        Kind::Boolean => format!("{key} must be a boolean"),
        Kind::Single => format!("{key} must be one of the choices"),
        Kind::Multi => format!("{key} must list distinct choices within the item bounds"),
    })
}

fn within(size: f64, min: Option<&Value>, max: Option<&Value>) -> bool {
    min.and_then(Value::as_f64).is_none_or(|min| size >= min)
        && max.and_then(Value::as_f64).is_none_or(|max| size <= max)
}

#[derive(Clone, Copy)]
enum Expect {
    String,
    Number,
    Count,
}

fn optional(value: Option<&Value>, expect: Expect) -> bool {
    let Some(value) = value else { return true };
    match expect {
        Expect::String => value.is_string(),
        Expect::Number => value.is_number(),
        Expect::Count => value.as_f64().is_some_and(|count| count.fract() == 0.0 && count >= 0.0),
    }
}

fn strings(value: &Value) -> Option<Vec<String>> {
    value.as_array()?.iter().map(|item| item.as_str().map(str::to_owned)).collect()
}

fn extra_keys(place: &str, value: &Map<String, Value>, allowed: &[&str]) -> Vec<String> {
    value
        .keys()
        .filter(|key| !allowed.contains(&key.as_str()))
        .map(|key| format!("{place} has an unknown key {key}"))
        .collect()
}
