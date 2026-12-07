// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/responses-schema.test.ts
//!
//! FR-OR2 (ADR 0011, section 5): every Open Responses cassette checked against the pinned excerpt
//! of the 2026-04-24 OpenAPI file, both read in place. The check reads a few JSON Schema keywords
//! and needs no validator. It reads only the shared fixture and cassettes, which the Rust
//! provider's tests replay: no lugos code is under test, so it passes before the provider exists.

use lugos_provider_http::internal::SseParser;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

type Schema = Map<String, Value>;

/// The keywords the check reads.
const CHECKED: [&str; 10] =
    ["type", "required", "properties", "items", "enum", "const", "$ref", "allOf", "oneOf", "anyOf"];
/// The keywords of the excerpt the check does not read: bounds, formats and documentation.
const NOT_CHECKED: [&str; 19] = [
    "additionalProperties",
    "default",
    "description",
    "discriminator",
    "example",
    "format",
    "maxItems",
    "maxLength",
    "maxProperties",
    "maximum",
    "minItems",
    "minLength",
    "minimum",
    "pattern",
    "title",
    "x-enumDescriptions",
    "x-openresponses-added-in",
    "x-unionDisplay",
    "x-unionTitle",
];

fn test_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../typescript/packages/provider-http/test")
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).expect("a readable file")
}

fn schema_of(value: &Value) -> Schema {
    value.as_object().cloned().unwrap_or_default()
}

fn list_of(value: Option<&Value>) -> Vec<Value> {
    value.and_then(Value::as_array).cloned().unwrap_or_default()
}

/// The excerpt: its schemas, the request body's schema and each standard event type's schema.
struct Excerpt {
    schemas: Schema,
    body: Schema,
    events: BTreeMap<String, Schema>,
}

impl Excerpt {
    fn resolve(&self, reference: &Value) -> Result<Schema, String> {
        let name = reference.as_str().unwrap_or("").replace("#/components/schemas/", "");
        match self.schemas.get(&name) {
            Some(Value::Object(schema)) => Ok(schema.clone()),
            _ => Err(format!("unresolved $ref {reference}")),
        }
    }
}

fn get(schema: &Schema, key: &str) -> Schema {
    schema.get(key).map(schema_of).unwrap_or_default()
}

fn load_excerpt() -> Excerpt {
    let path = test_dir().join("fixtures/open-responses-2026-04-24/openapi-excerpt.json");
    let root: Value = serde_json::from_str(&read(&path)).expect("JSON");
    let root = schema_of(&root);
    let schemas = get(&get(&root, "components"), "schemas");
    let post = get(&get(&get(&root, "paths"), "/responses"), "post");
    let body = get(&get(&get(&get(&post, "requestBody"), "content"), "application/json"), "schema");
    let ok = get(&get(&post, "responses"), "200");
    let stream = get(&get(&get(&ok, "content"), "text/event-stream"), "schema");
    let mut excerpt = Excerpt { schemas, body: Schema::new(), events: BTreeMap::new() };
    excerpt.body = excerpt.resolve(body.get("$ref").unwrap_or(&Value::Null)).expect("the body");
    for entry in list_of(stream.get("oneOf")) {
        let schema = excerpt.resolve(&schema_of(&entry)["$ref"]).expect("an event schema");
        let kind = list_of(get(&get(&schema, "properties"), "type").get("enum"));
        let kind = kind.first().and_then(Value::as_str).unwrap_or("").to_owned();
        excerpt.events.insert(kind, schema);
    }
    excerpt
}

/// The JSON type of a value, `integer` for a number with no fraction, as ECMAScript sees it.
fn type_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Array(_) => "array",
        Value::Number(number) if number.as_f64().is_some_and(|n| n.fract() == 0.0) => "integer",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Bool(_) => "boolean",
        Value::Object(_) => "object",
    }
}

fn has_type(value: &Value, kind: &Value) -> bool {
    let actual = type_of(value);
    kind == actual || (kind == "number" && actual == "integer")
}

/// The problems of `value` against `schema`, each naming the path of the field at fault.
fn validate(excerpt: &Excerpt, value: &Value, schema: &Schema, path: &str) -> Vec<String> {
    if let Some(reference) = schema.get("$ref") {
        let resolved = excerpt.resolve(reference).expect("a resolved $ref");
        return validate(excerpt, value, &resolved, path);
    }
    let mut problems = Vec::new();
    for nested in list_of(schema.get("allOf")) {
        problems.extend(validate(excerpt, value, &schema_of(&nested), path));
    }
    for keyword in ["anyOf", "oneOf"] {
        if !schema.contains_key(keyword) {
            continue;
        }
        let mut branches: Vec<Vec<String>> = list_of(schema.get(keyword))
            .iter()
            .map(|nested| validate(excerpt, value, &schema_of(nested), path))
            .collect();
        let matched = branches.iter().filter(|found| found.is_empty()).count();
        if keyword == "oneOf" && matched > 1 {
            problems.push(format!("{path}: matches {matched} oneOf branches"));
        } else if matched == 0 {
            // Report the closest branch: one whose type matched, then the one with fewest problems.
            let own = format!("{path}:");
            let rank = |found: &Vec<String>| {
                (found.iter().any(|problem| problem.starts_with(&own)), found.len())
            };
            branches.sort_by_key(rank);
            match branches.into_iter().next() {
                Some(closest) => problems.extend(closest),
                None => problems.push(format!("{path}: matches no {keyword} branch")),
            }
        }
    }
    if let Some(kind) = schema.get("type") {
        let types = match kind {
            Value::Array(types) => types.clone(),
            other => vec![other.clone()],
        };
        if !types.iter().any(|kind| has_type(value, kind)) {
            let names: Vec<&str> = types.iter().map(|kind| kind.as_str().unwrap_or("")).collect();
            problems.push(format!(
                "{path}: expected {}, got {}",
                names.join(" or "),
                type_of(value)
            ));
            return problems;
        }
    }
    let allowed = list_of(schema.get("enum"));
    if schema.contains_key("enum") && !allowed.contains(value) {
        problems.push(format!("{path}: {value} is not one of {}", Value::Array(allowed)));
    }
    if let Some(constant) = schema.get("const") {
        if constant != value {
            problems.push(format!("{path}: {value} is not {constant}"));
        }
    }
    if let Value::Object(object) = value {
        for field in list_of(schema.get("required")) {
            if let Some(field) = field.as_str() {
                if !object.contains_key(field) {
                    problems.push(format!("{path}.{field}: required field missing"));
                }
            }
        }
        for (field, nested) in get(schema, "properties") {
            if let Some(inner) = object.get(&field) {
                let inner_path = format!("{path}.{field}");
                problems.extend(validate(excerpt, inner, &schema_of(&nested), &inner_path));
            }
        }
    }
    if let (Value::Array(items), Some(item_schema)) = (value, schema.get("items")) {
        for (index, item) in items.iter().enumerate() {
            let item_path = format!("{path}[{index}]");
            problems.extend(validate(excerpt, item, &schema_of(item_schema), &item_path));
        }
    }
    problems
}

/// Every Open Responses cassette, by path relative to `test/cassettes`.
fn response_cassettes() -> BTreeMap<String, Value> {
    fn visit(root: &Path, directory: &Path, found: &mut BTreeMap<String, Value>) {
        for entry in std::fs::read_dir(directory).expect("a readable folder") {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                visit(root, &path, found);
            } else if path.extension().is_some_and(|extension| extension == "json") {
                let relative = path.strip_prefix(root).expect("under the root");
                let key = relative.to_string_lossy().replace('\\', "/");
                found.insert(key, serde_json::from_str(&read(&path)).expect("JSON"));
            }
        }
    }
    let root = test_dir().join("cassettes");
    let mut found = BTreeMap::new();
    for entry in std::fs::read_dir(&root).expect("the cassettes") {
        let path = entry.expect("an entry").path();
        let name = path.file_name().map(|name| name.to_string_lossy().into_owned());
        if path.is_dir() && name.is_some_and(|name| name.starts_with("responses-")) {
            visit(&root, &path, &mut found);
        }
    }
    found
}

/// Whether an event type is slug-prefixed: `^[a-z0-9_-]+:[a-z0-9_.-]+$`.
fn slug_prefixed(event: &str) -> bool {
    let Some((slug, name)) = event.split_once(':') else { return false };
    let lower = |text: &str, extra: &str| {
        !text.is_empty()
            && text
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || extra.contains(c))
    };
    lower(slug, "_-") && lower(name, "_.-")
}

/// The server-sent events of a body: their `event` field (none when the stream sets none) and
/// their `data` field.
fn sse_of(body: &str) -> Vec<(Option<String>, String)> {
    let mut parser = SseParser::default();
    let events = parser.feed(body.as_bytes());
    // The parser types an event without an `event` field `message`, as the standard does.
    events
        .into_iter()
        .map(|event| ((event.event != "message").then_some(event.event), event.data))
        .collect()
}

/// The problems of one server-sent event, each naming the event and the field's path.
fn check_event(excerpt: &Excerpt, index: usize, event: Option<&str>, data: &str) -> Vec<String> {
    if data.trim() == "[DONE]" {
        return Vec::new();
    }
    let name = format!("event {index} ({})", event.unwrap_or("no event field"));
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        return vec![format!("{name}: data is not JSON")];
    };
    let mut problems = Vec::new();
    let schema = event.and_then(|event| excerpt.events.get(event));
    if schema.is_none() && !slug_prefixed(event.unwrap_or("")) {
        problems.push(format!("{name}: not a standard or slug-prefixed event type"));
    }
    if schema_of(&value).get("type").and_then(Value::as_str) != event {
        problems.push(format!("{name}: data.type is not the event type"));
    }
    if let Some(schema) = schema {
        let found = validate(excerpt, &value, schema, "data");
        problems.extend(found.into_iter().map(|problem| format!("{name}: {problem}")));
    }
    problems
}

/// The problems of one cassette: its request body, then each event of its response.
fn check_cassette(excerpt: &Excerpt, cassette: &Value) -> Vec<String> {
    let request = get(&schema_of(cassette), "request");
    let response = get(&schema_of(cassette), "response");
    let mut problems = Vec::new();
    let text = request.get("body").and_then(Value::as_str).unwrap_or("");
    let body: Value = serde_json::from_str(text).expect("a JSON request body");
    let declared = get(&excerpt.body, "properties");
    for field in schema_of(&body).keys() {
        if !declared.contains_key(field) {
            problems.push(format!("request: body.{field} is not declared"));
        }
    }
    let found = validate(excerpt, &body, &excerpt.body, "body");
    problems.extend(found.into_iter().map(|problem| format!("request: {problem}")));
    let content_type = get(&response, "headers").get("content-type").cloned();
    if content_type
        .and_then(|kind| kind.as_str().map(str::to_owned))
        .is_some_and(|kind| kind.starts_with("text/event-stream"))
    {
        let text = response.get("body").and_then(Value::as_str).unwrap_or("");
        for (index, (event, data)) in sse_of(text).iter().enumerate() {
            problems.extend(check_event(excerpt, index, event.as_deref(), data));
        }
    }
    problems
}

/// The keywords used anywhere in a schema, its nested schemas included.
fn keywords_of(schema: &Value, into: &mut BTreeSet<String>) {
    let Value::Object(schema) = schema else { return };
    for (keyword, value) in schema {
        into.insert(keyword.clone());
        match keyword.as_str() {
            "properties" => schema_of(value).values().for_each(|nested| keywords_of(nested, into)),
            "items" | "additionalProperties" => keywords_of(value, into),
            "allOf" | "oneOf" | "anyOf" => {
                list_of(Some(value)).iter().for_each(|nested| keywords_of(nested, into))
            }
            _ => {}
        }
    }
}

/// Every string of a value that names a component schema.
fn refs_in(value: &Value, into: &mut Vec<Value>) {
    match value {
        Value::String(text) if text.starts_with("#/components/schemas/") => {
            into.push(value.clone())
        }
        Value::Array(items) => items.iter().for_each(|item| refs_in(item, into)),
        Value::Object(object) => object.values().for_each(|item| refs_in(item, into)),
        _ => {}
    }
}

/// FR-OR2: given the schema excerpt, vendored as the transitive $ref closure of CreateResponseBody
/// and the 24 streaming event schemas, with its source URL, the commit dce9ddb, the excerpt rule
/// and the Apache-2.0 licence text; every Open Responses cassette; two planted events written in
/// the test, one missing a required field of its schema and one with a field of the wrong JSON
/// type, when the fixture check reads them, then every request body holds only declared top-level
/// fields matching their schemas, every SSE event is standard or slug-prefixed with data.type
/// equal to it and holds the required fields of its schemas with their types, and the two planted
/// events fail, each naming the event and the field path
#[test]
fn cassettes_match_the_pinned_schema() {
    let excerpt = load_excerpt();

    // The fixture: its source, its rule, its licence, and a closed excerpt.
    let fixture = test_dir().join("fixtures/open-responses-2026-04-24");
    let source = read(&fixture.join("SOURCE.md"));
    assert!(source.contains("https://github.com/openresponses/openresponses"));
    assert!(source.contains("dce9ddb"));
    assert!(source.contains("Excerpt rule"));
    assert!(read(&fixture.join("LICENSE")).contains("Apache License"));
    assert_eq!(excerpt.events.len(), 24);
    let mut refs = Vec::new();
    refs_in(&Value::Object(excerpt.schemas.clone()), &mut refs);
    for reference in &refs {
        assert!(excerpt.resolve(reference).is_ok(), "{reference}");
    }

    // Every keyword of the excerpt is either read or listed as not checked.
    let mut used = BTreeSet::new();
    for schema in excerpt.schemas.values() {
        keywords_of(schema, &mut used);
    }
    let unknown: Vec<&String> = used
        .iter()
        .filter(|keyword| !CHECKED.contains(&keyword.as_str()))
        .filter(|keyword| !NOT_CHECKED.contains(&keyword.as_str()))
        .collect();
    assert_eq!(unknown, Vec::<&String>::new());

    // Every Open Responses cassette.
    let all = response_cassettes();
    assert!(!all.is_empty());
    let mut problems = BTreeMap::new();
    for (path, cassette) in &all {
        let found = check_cassette(&excerpt, cassette);
        if !found.is_empty() {
            problems.insert(path.clone(), found);
        }
    }
    let malformed = BTreeMap::from([
        (
            "responses-invalid-json/001-post-v1-responses.json".to_owned(),
            vec!["event 1 (response.output_text.delta): data is not JSON".to_owned()],
        ),
        (
            "responses-reasoning-text/002-post-v1-responses.json".to_owned(),
            vec!["request: body.input[1].content: expected null, got array".to_owned()],
        ),
    ]);
    assert_eq!(problems, malformed);

    // Two planted events.
    let missing = json!({
        "type": "response.output_text.delta",
        "sequence_number": 3,
        "item_id": "msg_1",
        "output_index": 0,
        "content_index": 0,
    });
    assert_eq!(
        check_event(&excerpt, 0, Some("response.output_text.delta"), &missing.to_string()),
        ["event 0 (response.output_text.delta): data.delta: required field missing"]
    );
    let wrong_type = json!({
        "type": "response.output_item.done",
        "sequence_number": 9,
        "output_index": 1,
        "item": {
            "type": "function_call",
            "id": "fc_1",
            "call_id": "call_1",
            "name": "get_weather",
            "arguments": { "city": "Paris" },
            "status": "completed",
        },
    });
    assert_eq!(
        check_event(&excerpt, 0, Some("response.output_item.done"), &wrong_type.to_string()),
        ["event 0 (response.output_item.done): data.item.arguments: expected string, got object"]
    );
}
