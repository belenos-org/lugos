// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The envelope a sealed value is stored as (ADR 0017, section 7; ADR 0021, section 6), its
//! base64url, and the errors of a value that does not open.

use serde::de::Error as _;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::error::Error;
use std::fmt;

/// A sealed value: the key id in clear, the IV and the ciphertext with its tag, both in unpadded
/// base64url. Its JSON form is `{"v":1,"kid":…,"iv":…,"ct":…}`, in that order; reading another
/// form, or another version, fails.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Envelope {
    /// The id of the key that sealed it.
    pub kid: String,
    /// The 12-byte IV.
    pub iv: String,
    /// The ciphertext followed by its 16-byte tag.
    pub ct: String,
}

impl Envelope {
    pub(crate) fn new(kid: String, iv: &[u8], ct: &[u8]) -> Self {
        Self { kid, iv: base64url(iv), ct: base64url(ct) }
    }

    /// The JSON text of the envelope, as a text slot holds it.
    pub(crate) fn text(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    /// The envelope as a JSON value, as a JSON slot holds it.
    pub(crate) fn value(&self) -> Value {
        serde_json::to_value(self).unwrap_or_default()
    }
}

impl Serialize for Envelope {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut envelope = serializer.serialize_struct("Envelope", 4)?;
        envelope.serialize_field("v", &1)?;
        envelope.serialize_field("kid", &self.kid)?;
        envelope.serialize_field("iv", &self.iv)?;
        envelope.serialize_field("ct", &self.ct)?;
        envelope.end()
    }
}

impl<'de> Deserialize<'de> for Envelope {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let envelope = envelope_of(&value).filter(|_| value.is_object());
        envelope.ok_or_else(|| D::Error::custom("not an envelope of version 1"))
    }
}

/// The envelope `sealed` holds, as an object or as its JSON text; `None` for anything else.
pub(crate) fn envelope_of(sealed: &Value) -> Option<Envelope> {
    let parsed;
    let value = match sealed {
        Value::String(text) => {
            parsed = serde_json::from_str::<Value>(text).ok()?;
            &parsed
        }
        value => value,
    };
    let text = |name: &str| value.get(name).and_then(Value::as_str).map(str::to_owned);
    if value.get("v").and_then(Value::as_f64) != Some(1.0) {
        return None;
    }
    Some(Envelope { kid: text("kid")?, iv: text("iv")?, ct: text("ct")? })
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// `bytes` in base64url without padding, as the reference writes it.
pub(crate) fn base64url(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let word = chunk
            .iter()
            .enumerate()
            .fold(0u32, |word, (i, b)| word | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            text.push(char::from(ALPHABET[((word >> (18 - 6 * i)) & 63) as usize]));
        }
    }
    text
}

/// The bytes of `text` read as the reference reads them: `-` and `_` as `+` and `/`, then the
/// forgiving base64 decode of `atob`, which accepts ASCII whitespace, `=` padding to a multiple of
/// four and the standard alphabet; `None` for anything `atob` refuses.
pub(crate) fn bytes_of(text: &str) -> Option<Vec<u8>> {
    let mut chars: Vec<u8> =
        text.bytes().filter(|b| !matches!(b, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')).collect();
    if chars.len() % 4 == 0 {
        for _ in 0..2 {
            if chars.last() == Some(&b'=') {
                chars.pop();
            }
        }
    }
    if chars.len() % 4 == 1 {
        return None;
    }
    let mut bytes = Vec::with_capacity(chars.len() * 3 / 4);
    let (mut word, mut bits) = (0u32, 0);
    for char in chars {
        let digit = match char {
            b'+' => 62,
            b'/' => 63,
            char => ALPHABET.iter().position(|a| *a == char)? as u32,
        };
        word = (word << 6) | digit;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((word >> bits) as u8);
        }
    }
    Some(bytes)
}

/// A sealed value that did not open: the reference's `LugosError` coded `store_decrypt_failed`, or
/// `store_key_unavailable` when the key ring has no key for its id. It never holds the plaintext.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum CipherError {
    /// The value is not an envelope, was tampered with, or was sealed for another place.
    DecryptFailed(String),
    /// The key ring has no key with the envelope's id.
    KeyUnavailable(String),
}

impl CipherError {
    /// The reference's code: `store_decrypt_failed` or `store_key_unavailable`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::DecryptFailed(_) => "store_decrypt_failed",
            Self::KeyUnavailable(_) => "store_key_unavailable",
        }
    }
}

impl fmt::Display for CipherError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::DecryptFailed(message) | Self::KeyUnavailable(message)) = self;
        write!(formatter, "{}: {message}", self.code())
    }
}

impl Error for CipherError {}
