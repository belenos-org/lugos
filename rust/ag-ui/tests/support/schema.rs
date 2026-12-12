// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The vendored AG-UI 1.0 schema (`conformance/ag-ui/schema.json`), read in place, and the JSON
//! Schema keywords it uses, checked by hand: no validator crate enters the lock. A keyword this
//! reader does not know fails the test instead of passing in silence.

use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::sync::OnceLock;

fn schema() -> &'static Value {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    SCHEMA.get_or_init(|| super::read_json("ag-ui/schema.json"))
}

/// Whether `event` is a valid AG-UI 1.0 event.
pub fn is_event(event: &Value) -> bool {
    check(&schema()["$defs"]["Event"], event).is_some()
}

/// The properties `schema` evaluated in `value`, or `None` when `value` is not valid.
fn check(schema: &Value, value: &Value) -> Option<BTreeSet<String>> {
    let rules = schema.as_object().expect("an object schema");
    let mut seen = BTreeSet::new();
    let fields = value.as_object();
    for (keyword, rule) in rules {
        let valid = match keyword.as_str() {
            "$anchor" | "description" | "default" | "contentEncoding" | "unevaluatedProperties" => {
                true
            }
            "$ref" => {
                let name = rule.as_str().expect("a reference").trim_start_matches("#/$defs/");
                seen.append(&mut check(&self::schema()["$defs"][name], value)?);
                true
            }
            "type" => match rule.as_str().expect("one type") {
                "string" => value.is_string(),
                "object" => value.is_object(),
                "array" => value.is_array(),
                "boolean" => value.is_boolean(),
                "null" => value.is_null(),
                "number" => value.is_number(),
                "integer" => value.as_f64().is_some_and(|number| number.fract() == 0.0),
                other => panic!("the type {other}"),
            },
            "const" => rule == value,
            "enum" => rule.as_array().expect("values").contains(value),
            "minimum" => value.as_f64() >= rule.as_f64(),
            "maximum" => value.is_null() || value.as_f64() <= rule.as_f64(),
            "minItems" => value.as_array().map(|items| items.len() as u64) >= rule.as_u64(),
            "items" => {
                let items = value.as_array().map(Vec::as_slice).unwrap_or_default();
                items.iter().all(|item| check(rule, item).is_some())
            }
            "required" => fields.is_none_or(|fields| {
                let names = rule.as_array().expect("names");
                names.iter().all(|name| fields.contains_key(name.as_str().expect("a name")))
            }),
            "properties" => {
                let empty = Map::new();
                for (name, rule) in rule.as_object().expect("properties") {
                    if let Some(field) = fields.unwrap_or(&empty).get(name) {
                        check(rule, field)?;
                        seen.insert(name.clone());
                    }
                }
                true
            }
            "additionalProperties" => {
                assert_eq!(rule, &Value::Bool(true), "additionalProperties");
                seen.extend(fields.into_iter().flat_map(Map::keys).cloned());
                true
            }
            "allOf" => {
                for each in rule.as_array().expect("schemas") {
                    seen.append(&mut check(each, value)?);
                }
                true
            }
            "oneOf" => {
                let branches = rule.as_array().expect("schemas").iter();
                let mut valid: Vec<_> = branches.filter_map(|each| check(each, value)).collect();
                let only = if valid.len() == 1 { valid.pop() } else { None };
                seen.append(&mut only?);
                true
            }
            "not" => check(rule, value).is_none(),
            other => panic!("the keyword {other} of the AG-UI schema is not checked"),
        };
        if !valid {
            return None;
        }
    }
    if let (Some(closed), Some(fields)) = (rules.get("unevaluatedProperties"), fields) {
        assert_eq!(closed, &Value::Bool(false), "unevaluatedProperties");
        if fields.keys().any(|name| !seen.contains(name)) {
            return None;
        }
    }
    Some(seen)
}
