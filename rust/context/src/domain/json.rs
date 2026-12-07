// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The text the reference's `JSON.stringify` writes for a serializable value: struct fields in
//! their declared order, which is the reference's, and numbers as ECMAScript writes them. A
//! `serde_json::Value` keeps its object keys sorted (divergence D-9), and they are written so.

use lugos_core::json_text;
use serde::Serialize;
use serde_json::Value;
use serde_json::ser::Formatter;
use std::io;

/// Writes every number as `json_text` does: as the double ECMAScript holds.
struct EcmaScript;

impl EcmaScript {
    fn number<W: ?Sized + io::Write>(writer: &mut W, value: impl Into<Value>) -> io::Result<()> {
        writer.write_all(json_text(&value.into()).as_bytes())
    }
}

impl Formatter for EcmaScript {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        Self::number(writer, value)
    }

    fn write_u64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: u64) -> io::Result<()> {
        Self::number(writer, value)
    }

    fn write_i64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: i64) -> io::Result<()> {
        Self::number(writer, value)
    }
}

/// `JSON.stringify(value)` of the reference, for a value whose JSON form cannot fail.
pub(crate) fn text(value: &impl Serialize) -> String {
    let mut bytes = Vec::new();
    let mut serializer = serde_json::Serializer::with_formatter(&mut bytes, EcmaScript);
    // Writing a message, a request or a JSON value to memory cannot fail.
    let _ = value.serialize(&mut serializer);
    String::from_utf8(bytes).unwrap_or_default()
}
