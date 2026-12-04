// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The one metadata filter predicate.

use serde_json::{Map, Value};

/// Equality conditions on metadata keys: every key of the clause must hold. Its values are
/// strings, numbers, booleans or `null`.
pub type FilterClause = Map<String, Value>;

/// A list of clauses that must all hold.
pub type Filter = Vec<FilterClause>;

/// Whether `metadata` satisfies every clause of `filter`: for each key of a clause, the metadata
/// has that key with a strictly equal value. A missing key never matches, not even `null`; an
/// object or an array never equals anything, and numbers compare by value (`1` equals `1.0`).
#[must_use]
pub fn matches_filter(metadata: &Map<String, Value>, filter: &[FilterClause]) -> bool {
    filter.iter().all(|clause| {
        clause
            .iter()
            .all(|(key, wanted)| metadata.get(key).is_some_and(|value| same(value, wanted)))
    })
}

/// JavaScript's `===` on JSON values.
fn same(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        (Value::Array(_) | Value::Object(_), _) | (_, Value::Array(_) | Value::Object(_)) => false,
        _ => left == right,
    }
}
