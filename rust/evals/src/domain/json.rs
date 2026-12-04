// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! JSON and decimal text as ECMAScript writes them, so that a JSONL file or a Markdown report is
//! the reference's byte for byte: numbers in the canonicalizer's form (`Number::toString`), and
//! `toFixed`, which rounds the exact decimal value half up.

use serde::Serialize;
use serde_json::ser::{Formatter, Serializer};
use std::io;

/// Writes numbers as ECMAScript does; strings and the rest as `serde_json`'s compact form, which
/// escapes as `JSON.stringify` does.
struct EcmaScriptFormatter;

impl Formatter for EcmaScriptFormatter {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(number(value).as_bytes())
    }

    fn write_f32<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f32) -> io::Result<()> {
        self.write_f64(writer, f64::from(value))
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

/// `JSON.stringify(value)`: struct fields in declaration order, map keys in the map's order.
/// Serializing to memory fails only on a map with non-string keys, which no type here has.
pub(crate) fn to_json<T: Serialize>(value: &T) -> String {
    let mut bytes = Vec::new();
    let _ = value.serialize(&mut Serializer::with_formatter(&mut bytes, EcmaScriptFormatter));
    String::from_utf8(bytes).unwrap_or_default()
}

/// A number as ECMAScript writes the double (`Number::toString`, radix 10), as the canonicalizer
/// of `lugos-testing` writes it.
pub(crate) fn number(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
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

/// `value.toFixed(digits)`: the decimal nearest the exact value of the double, a tie rounded up
/// (away from zero), and `Number::toString` from 10^21 on.
pub(crate) fn to_fixed(value: f64, digits: usize) -> String {
    if !value.is_finite() || value.abs() >= 1e21 {
        return number(value);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // 1,100 decimals hold the exact value of any double, whose expansion has at most 1,074.
    let exact = format!("{:.1100}", value.abs());
    let (whole, fraction) = exact.split_once('.').unwrap_or((&exact, ""));
    let mut kept: Vec<u8> = whole.bytes().chain(fraction.bytes().take(digits)).collect();
    if fraction.as_bytes().get(digits).is_some_and(|digit| *digit >= b'5') {
        let mut index = kept.len();
        loop {
            if index == 0 {
                kept.insert(0, b'1');
                break;
            }
            index -= 1;
            if let Some(digit) = kept.get_mut(index) {
                if *digit == b'9' {
                    *digit = b'0';
                } else {
                    *digit += 1;
                    break;
                }
            }
        }
    }
    let text = String::from_utf8(kept).unwrap_or_default();
    let (integer, decimals) = text.split_at(text.len() - digits);
    if digits == 0 { format!("{sign}{integer}") } else { format!("{sign}{integer}.{decimals}") }
}
