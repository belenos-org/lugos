// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Which route a request names, read from its path still encoded.

/// What a request asks of the router.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Route {
    /// A run of the agent served under this name, or under a name that does not decode.
    Run(Option<String>),
    /// The approval queue.
    Queue,
}

/// The path of a URL, absolute or without its origin, with no query and no fragment.
fn path_of(url: &str) -> &str {
    let url = url.split(['?', '#']).next().unwrap_or_default();
    match url.split_once("://") {
        Some((_, rest)) if !url.starts_with('/') => {
            rest.find('/').and_then(|at| rest.get(at..)).unwrap_or_default()
        }
        _ => url,
    }
}

/// The name a path segment encodes, decoded once, or `None` when it does not decode: a malformed
/// escape, or bytes that are not UTF-8. An encoded slash stays encoded, as the reference keeps it.
fn decoded(segment: &str) -> Option<String> {
    let mut parts = segment.split('%');
    let mut bytes = parts.next().unwrap_or_default().as_bytes().to_vec();
    for part in parts {
        let (code, rest) = part.split_at_checked(2)?;
        if code.eq_ignore_ascii_case("2f") {
            bytes.push(b'%');
            bytes.extend(part.as_bytes());
            continue;
        }
        if !code.bytes().all(|digit| digit.is_ascii_hexdigit()) {
            return None;
        }
        bytes.push(u8::from_str_radix(code, 16).ok()?);
        bytes.extend(rest.as_bytes());
    }
    String::from_utf8(bytes).ok()
}

/// The route of a request under `base`, a prefix as [`encoded`] gives it. Paths match exactly.
pub(crate) fn route(base: &str, method: &str, url: &str) -> Option<Route> {
    let path = path_of(url).strip_prefix(base)?;
    if path == "/approvals" {
        return (method == "GET").then_some(Route::Queue);
    }
    let name = path.strip_prefix("/agents/")?.strip_suffix("/runs")?;
    let named = method == "POST" && !name.is_empty() && !name.contains('/');
    named.then(|| Route::Run(decoded(name)))
}

/// The prefix as a request's path holds it: after a slash, percent-encoded.
pub(crate) fn encoded(prefix: &str) -> String {
    let mut path = String::new();
    if !prefix.is_empty() && !prefix.starts_with('/') {
        path.push('/');
    }
    for byte in prefix.bytes() {
        if byte.is_ascii_alphanumeric() || b"/%!$&'()*+,;=:@[]|-._~".contains(&byte) {
            path.push(char::from(byte));
        } else {
            path.push_str(&format!("%{byte:02X}"));
        }
    }
    path
}
