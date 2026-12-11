// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Key-like values: found, and redacted from cassettes. The scan is the reference's regular
//! expression, written as a matcher: at each position its five alternatives are tried in order,
//! without case, and a match resumes the scan after its end.

use regex::Regex;

/// What replaces a secret in a cassette.
pub(crate) const REDACTED: &str = "[REDACTED]";

/// `url` as a cassette records it: its userinfo and the values of its `key`, `api_key`, `api-key`,
/// `access_token` and `token` query parameters, whatever their length, replaced by `[REDACTED]`,
/// then key-like values. One expression does both: its unmatched groups are empty, and it is
/// constant, so building it never fails.
pub(crate) fn redact_url(url: &str) -> String {
    let rule = r"(?i)^([a-z][a-z0-9+.-]*://)[^/?#]*(@)|([?&](?:key|api_key|api-key|access_token|token)=)[^&#]+";
    let redacted = Regex::new(rule).map(|rule| rule.replace_all(url, "${1}${3}[REDACTED]${2}"));
    redact(&redacted.map_or_else(|_| url.to_owned(), Into::into))
}

/// `\w`: an ASCII letter, digit or underscore.
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `[\w+-]`: the characters of a base64-like key.
fn keyish(c: char) -> bool {
    word(c) || c == '+' || c == '-'
}

/// ECMAScript's `\s`.
fn space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// The end of the longest run of `class` from `at`.
fn run(text: &[char], at: usize, class: impl Fn(char) -> bool) -> usize {
    let at = at.min(text.len());
    text[at..].iter().position(|&c| !class(c)).map_or(text.len(), |len| at + len)
}

/// Whether `text` holds `prefix`, without case, at `at`.
fn starts(text: &[char], at: usize, prefix: &str) -> bool {
    prefix.chars().enumerate().all(|(offset, expected)| {
        text.get(at + offset).is_some_and(|c| c.eq_ignore_ascii_case(&expected))
    })
}

/// Whether a word boundary `\b` lies at `at`.
fn boundary(text: &[char], at: usize) -> bool {
    let before = at.checked_sub(1).and_then(|index| text.get(index)).is_some_and(|&c| word(c));
    before != text.get(at).is_some_and(|&c| word(c))
}

/// `\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`: the end of a UUID at `at`.
fn uuid(text: &[char], at: usize) -> Option<usize> {
    let mut end = at;
    for (index, len) in [8, 4, 4, 4, 12].into_iter().enumerate() {
        if index > 0 {
            (text.get(end) == Some(&'-')).then_some(())?;
            end += 1;
        }
        (run(text, end, |c| c.is_ascii_hexdigit()) >= end + len).then_some(())?;
        end += len;
    }
    boundary(text, end).then_some(end)
}

/// The end of the key-like value starting at `at`, if one does.
fn key_at(text: &[char], at: usize) -> Option<usize> {
    let opens = boundary(text, at);
    // \bBearer\s+[\w.~+/=-]{8,}
    if opens && starts(text, at, "bearer") {
        let spaces = run(text, at + 6, space);
        let end = run(text, spaces, |c| word(c) || ".~+/=-".contains(c));
        if spaces > at + 6 && end >= spaces + 8 {
            return Some(end);
        }
    }
    // \bsk-[\w-]{16,}
    if opens && starts(text, at, "sk-") {
        let end = run(text, at + 3, |c| word(c) || c == '-');
        if end >= at + 19 {
            return Some(end);
        }
    }
    if let Some(end) = uuid(text, at).filter(|_| opens) {
        return Some(end);
    }
    // \b[0-9a-f]{32,}\b
    let end = run(text, at, |c| c.is_ascii_hexdigit());
    if opens && end >= at + 32 && boundary(text, end) {
        return Some(end);
    }
    // (?<![\w+-])(?=[\w+-]*\d)(?=[\w+-]*[a-z])[\w+-]{40,}={0,2}
    let free = at.checked_sub(1).and_then(|index| text.get(index)).is_none_or(|&c| !keyish(c));
    let end = run(text, at, keyish);
    let key = &text[at.min(end)..end];
    let mixed = key.iter().any(char::is_ascii_digit) && key.iter().any(char::is_ascii_alphabetic);
    (free && end >= at + 40 && mixed).then(|| run(text, end, |c| c == '=').min(end + 2))
}

/// The spans of the key-like values of `text`, as character indexes.
fn spans(text: &[char]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < text.len() {
        match key_at(text, at) {
            Some(end) => {
                found.push((at, end));
                at = end;
            }
            None => at += 1,
        }
    }
    found
}

/// The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64.
///
/// ```
/// assert_eq!(lugos_testing::find_key_like("key sk-proj-AbCdEf0123456789ghij").len(), 1);
/// assert!(lugos_testing::find_key_like("Hello, world!").is_empty());
/// ```
pub fn find_key_like(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    spans(&chars).into_iter().map(|(start, end)| chars[start..end].iter().collect()).collect()
}

/// `text` with every key-like value replaced by `[REDACTED]`.
pub(crate) fn redact(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for (start, end) in spans(&chars) {
        out.extend(&chars[from..start]);
        out.push_str(REDACTED);
        from = end;
    }
    out.extend(&chars[from..]);
    out
}
