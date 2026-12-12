// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! JSON values and the readers that keep the reference's distinctions (ADR 0018, section 3).

use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};
use serde::{Deserialize, Deserializer};
use serde_json::ser::Formatter;
use serde_json::{Map, Value};
use std::io;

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

/// Writes numbers as ECMAScript does: every number is a double. With `exact`, a number is read back
/// as it was: an integer keeps its digits, and a double above 2^53 ends in `.0`.
struct EcmaScript {
    exact: bool,
}

impl Formatter for EcmaScript {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        let text = number(value);
        writer.write_all(text.as_bytes())?;
        let integer = value.abs() >= 9_007_199_254_740_992.0 && !text.contains('e');
        writer.write_all(if self.exact && integer { b".0" } else { b"" })
    }

    #[allow(clippy::cast_precision_loss)] // ECMAScript holds every number as a double
    fn write_u64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: u64) -> io::Result<()> {
        if self.exact {
            return write!(writer, "{value}");
        }
        self.write_f64(writer, value as f64)
    }

    #[allow(clippy::cast_precision_loss)] // ECMAScript holds every number as a double
    fn write_i64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: i64) -> io::Result<()> {
        if self.exact {
            return write!(writer, "{value}");
        }
        self.write_f64(writer, value as f64)
    }
}

/// A double as ECMAScript's `Number::toString` writes it (radix 10). JSON holds no NaN nor
/// infinity.
fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // `{:e}` gives the shortest digits that round-trip: `d[.ddd]e<exponent>`.
    let scientific = format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits = mantissa.replace('.', "");
    let k = i64::try_from(digits.len()).unwrap_or(i64::MAX);
    let n = exponent.parse::<i64>().unwrap_or_default() + 1;
    let zeros = |count: i64| "0".repeat(usize::try_from(count).unwrap_or_default());
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", zeros(n - k))
    } else if 0 < n && n <= 21 {
        let (whole, fraction) = digits.split_at(usize::try_from(n).unwrap_or_default());
        format!("{whole}.{fraction}")
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", zeros(-n))
    } else {
        let (first, rest) = digits.split_at(1);
        let point = if rest.is_empty() { String::new() } else { format!(".{rest}") };
        format!("{first}{point}e{}{}", if n > 0 { "+" } else { "-" }, (n - 1).abs())
    };
    format!("{sign}{body}")
}

/// An array index as ECMAScript reads a property key: a canonical integer below 2^32 - 1.
fn index(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|at| *at < u32::MAX && at.to_string() == key)
}

/// A value whose objects list their array-index keys first, in ascending numeric order, then
/// their other keys in the map's order.
struct Ordered<'a>(&'a Value);

impl Serialize for Ordered<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.0 {
            Value::Array(items) => {
                let mut seq = serializer.serialize_seq(Some(items.len()))?;
                for item in items {
                    seq.serialize_element(&Ordered(item))?;
                }
                seq.end()
            }
            Value::Object(entries) => {
                let mut keys: Vec<(Option<u32>, &String)> =
                    entries.keys().map(|key| (index(key), key)).collect();
                // A stable sort: the other keys keep the map's order.
                keys.sort_by_key(|(at, _)| at.map_or((1, 0), |at| (0, at)));
                let mut map = serializer.serialize_map(Some(keys.len()))?;
                for (_, key) in keys {
                    map.serialize_entry(key, &Ordered(&entries[key]))?;
                }
                map.end()
            }
            other => other.serialize(serializer),
        }
    }
}

/// The text the reference's `JSON.stringify(value)` writes: numbers as ECMAScript writes them
/// (`1` for `1.0`, `10000000000000000` for `1e16`, `1e-7`, an integer as the double it rounds
/// to), and an object's array-index keys first, in ascending numeric order. A `Value` keeps its
/// other keys sorted, not in insertion order (divergence D-9), and they are written in that order.
#[must_use]
pub fn json_text(value: &Value) -> String {
    written(value, EcmaScript { exact: false })
}

/// [`json_text`], but with numbers that are read back as they are: for a text that a later process
/// runs, such as the edited input a request holds.
pub(crate) fn exact_json_text(value: &Value) -> String {
    written(value, EcmaScript { exact: true })
}

fn written(value: &Value, formatter: EcmaScript) -> String {
    let mut bytes = Vec::new();
    let mut serializer = serde_json::Serializer::with_formatter(&mut bytes, formatter);
    // Writing a JSON value to memory cannot fail.
    let _ = Ordered(value).serialize(&mut serializer);
    String::from_utf8(bytes).unwrap_or_default()
}
