// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Reads a golden set's cases from JSONL text (ADR 0007, section 5). The caller reads the file, so
//! a dataset is versioned with the application and this crate touches no file system.

use super::json::to_json;
use super::markdown::is_blank;
use super::score::EvalCase;
use lugos_core::LugosError;
use serde_json::{Map, Value};
use std::collections::HashMap;

/// A trajectory entry: a string `name`, and either an `input` or a string `raw`, not both.
fn is_entry(value: &Value) -> bool {
    let Some(entry) = value.as_object() else { return false };
    if !entry.get("name").is_some_and(Value::is_string) {
        return false;
    }
    match entry.get("raw") {
        Some(raw) => raw.is_string() && !entry.contains_key("input"),
        None => entry.contains_key("input"),
    }
}

/// Whether `expected` is absent, or an object whose `trajectory`, if present, lists entries.
fn is_expected(expected: Option<&Value>) -> bool {
    match expected {
        None => true,
        Some(Value::Object(fields)) => match fields.get("trajectory") {
            None => true,
            Some(Value::Array(entries)) => entries.iter().all(is_entry),
            Some(_) => false,
        },
        Some(_) => false,
    }
}

fn case_of(fields: &Map<String, Value>, number: usize) -> Result<EvalCase, LugosError> {
    let mistake = |why: &str| LugosError::config(format!("line {number}: {why}"));
    let Some(Value::String(id)) = fields.get("id") else { return Err(mistake("no string id")) };
    if fields.get("shouldAbstain").is_some_and(|flag| !flag.is_boolean()) {
        return Err(mistake("shouldAbstain is not a boolean"));
    }
    if !is_expected(fields.get("expected")) {
        return Err(mistake("expected is not { output?, trajectory? }"));
    }
    let mut case: EvalCase = serde_json::from_value(Value::Object(fields.clone()))
        .map_err(|error| mistake(&format!("not a case ({error})")))?;
    case.id.clone_from(id);
    Ok(case)
}

/// Reads one JSON object per line, in file order; blank lines are skipped. A line that is not a
/// JSON object, has no string `id`, has a non-boolean `shouldAbstain`, an `expected` that is not
/// `{ output?, trajectory? }` or repeats an `id` is a `config_invalid` error naming its line
/// (counted from 1). Other keys travel with their case, in [`EvalCase::fields`].
///
/// # Errors
///
/// `config_invalid`, naming the line, for any of the mistakes above.
pub fn read_cases(text: &str) -> Result<Vec<EvalCase>, LugosError> {
    let mut cases = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (index, line) in text.split('\n').enumerate() {
        if is_blank(line) {
            continue;
        }
        let number = index + 1;
        let value: Value = serde_json::from_str(line)
            .map_err(|_| LugosError::config(format!("line {number}: not JSON")))?;
        let Value::Object(fields) = value else {
            return Err(LugosError::config(format!("line {number}: not a JSON object")));
        };
        let case = case_of(&fields, number)?;
        if let Some(first) = seen.get(&case.id) {
            let id = &case.id;
            return Err(LugosError::config(format!(
                "line {number}: id {id} already on line {first}"
            )));
        }
        seen.insert(case.id.clone(), number);
        cases.push(case);
    }
    Ok(cases)
}

/// Writes `cases` as JSONL, one case per line, which [`read_cases`] reads back equal. Numbers are
/// written as ECMAScript writes them; the caller writes the text where it wants.
#[must_use]
pub fn format_cases(cases: &[EvalCase]) -> String {
    let mut text = String::new();
    for case in cases {
        text.push_str(&to_json(case));
        text.push('\n');
    }
    text
}
