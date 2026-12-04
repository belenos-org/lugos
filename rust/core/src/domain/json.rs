// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! JSON values and the readers that keep the reference's distinctions (ADR 0018, section 3).

use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

/// A JSON Schema document, kept as plain data; lugos does not validate with it.
pub type JsonSchema = Map<String, Value>;

/// Reads a field that is present, so that JSON `null` is `Some(Value::Null)`; an absent field is
/// `None` through `#[serde(default)]`.
pub(crate) fn present<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// Reads a JSON value that must be present: a missing field is an error, not `null`.
pub(crate) fn required<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Value, D::Error> {
    Value::deserialize(deserializer)
}
