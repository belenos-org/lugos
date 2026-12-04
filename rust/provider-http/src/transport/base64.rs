// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Base64 encoding (RFC 4648, sections 4 and 5), hand-written (ADR 0018, section 7).

const STANDARD: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL_SAFE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// `bytes` as six-bit groups in `alphabet`, each group of three bytes giving four characters;
/// a last group of one or two bytes gives two or three, then `=` up to four when `pad`.
fn encode(bytes: &[u8], alphabet: &[u8; 64], pad: bool) -> String {
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let byte = |at: usize| u32::from(group.get(at).copied().unwrap_or(0));
        let bits = (byte(0) << 16) | (byte(1) << 8) | byte(2);
        for index in 0..=group.len() {
            text.push(char::from(alphabet[(bits >> (18 - 6 * index)) as usize & 63]));
        }
        if pad {
            text.extend(std::iter::repeat_n('=', 3 - group.len()));
        }
    }
    text
}

/// `bytes` in base64 with the standard alphabet and padding (RFC 4648, section 4).
pub fn base64(bytes: &[u8]) -> String {
    encode(bytes, STANDARD, true)
}

/// `bytes` in base64url, the URL- and file-name-safe alphabet, without padding (RFC 4648,
/// section 5): text that is a token in an HTTP header parameter.
pub fn base64url(bytes: &[u8]) -> String {
    encode(bytes, URL_SAFE, false)
}
