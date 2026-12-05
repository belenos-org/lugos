// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `JSON.stringify` of a JSON value whose object keys were sorted, byte for byte: numbers as
//! ECMAScript writes them, strings escaped as `serde_json` and `JSON.stringify` both escape them,
//! and an object's keys in the order an ECMAScript object holds sorted keys: array-index keys
//! first, in numeric order, then the others by UTF-16 code units.

use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};
use serde_json::Value;
use serde_json::ser::Formatter;
use std::cmp::Ordering;
use std::io;

/// Writes numbers as ECMAScript does.
struct EcmaScript;

impl Formatter for EcmaScript {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(number(value).as_bytes())
    }

    #[allow(clippy::cast_precision_loss)] // ECMAScript holds every number as a double
    fn write_u64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: u64) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }

    #[allow(clippy::cast_precision_loss)] // ECMAScript holds every number as a double
    fn write_i64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: i64) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }
}

/// A number as ECMAScript writes the double (`Number::toString`, radix 10). JSON holds no NaN
/// nor infinity.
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

/// A value whose objects list their keys in the order an ECMAScript object holds them.
pub(crate) struct Ordered<'a>(pub(crate) &'a Value);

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
                let mut keys: Vec<&String> = entries.keys().collect();
                keys.sort_by(|a, b| match (index(a), index(b)) {
                    (Some(a), Some(b)) => a.cmp(&b),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => a.encode_utf16().cmp(b.encode_utf16()),
                });
                let mut map = serializer.serialize_map(Some(keys.len()))?;
                for key in keys {
                    map.serialize_entry(key, &Ordered(&entries[key]))?;
                }
                map.end()
            }
            other => other.serialize(serializer),
        }
    }
}

/// `JSON.stringify` of `value` with its object keys sorted, as the reference sorts them first.
pub(crate) fn stringify(value: &Value) -> String {
    let mut bytes = Vec::new();
    let mut serializer = serde_json::Serializer::with_formatter(&mut bytes, EcmaScript);
    // Writing JSON values to memory cannot fail.
    let _ = Ordered(value).serialize(&mut serializer);
    String::from_utf8(bytes).unwrap_or_default()
}
