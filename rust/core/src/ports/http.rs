// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The HTTP transport port: the exchange the caller's HTTP client performs, shared by
//! `lugos-provider-http`, which re-exports these items, and the protocol clients (ADR 0027, §2).

use super::BoxError;
use futures::{future::BoxFuture, stream::BoxStream};

/// An HTTP request: its method, URL, headers in order, and body. Its `Debug` output shows the
/// value of a secret header (a name holding `authorization`, `api-key`, `auth-token` or `cookie`,
/// without case), the URL's userinfo and the values of its key query parameters as `[REDACTED]`.
#[derive(Clone, PartialEq, Eq, Default)]
pub struct HttpRequest {
    /// The method, such as `POST`.
    pub method: String,
    /// The absolute URL, with its query.
    pub url: String,
    /// The headers, in the order they are sent.
    pub headers: Vec<(String, String)>,
    /// The body's bytes; empty for none.
    pub body: Vec<u8>,
}

/// Whether the header `name` carries a credential, so that `Debug` must not print its value.
fn secret_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["authorization", "api-key", "auth-token", "cookie"].iter().any(|word| name.contains(word))
}

/// `url` with its userinfo and the values of its `key`, `api_key`, `api-key`, `access_token` and
/// `token` query parameters (without case) shown as `[REDACTED]`: `lugos_testing`'s cassette rule.
fn redact_url(url: &str) -> String {
    let scheme = |c: char| c.is_ascii_alphanumeric() || "+.-".contains(c);
    let start = url.find("://").filter(|&at| {
        url[..at].starts_with(|c: char| c.is_ascii_alphabetic()) && url[..at].chars().all(scheme)
    });
    let start = start.map_or(0, |at| at + 3);
    let host = url[start..].find(['/', '?', '#']).map_or(url.len(), |end| start + end);
    let (mut out, mut from) = match url[start..host].rfind('@') {
        Some(at) if start > 0 => (format!("{}[REDACTED]", &url[..start]), start + at),
        _ => (String::new(), 0),
    };
    for (index, _) in url.match_indices(['?', '&']) {
        let rest = &url[index + 1..];
        let names = ["key=", "api_key=", "api-key=", "access_token=", "token="];
        let name = names.into_iter().find(|name| {
            rest.get(..name.len()).is_some_and(|text| text.eq_ignore_ascii_case(name))
        });
        let value = index + 1 + name.map_or(0, str::len);
        let end = url[value..].find(['&', '#']).map_or(url.len(), |len| value + len);
        if name.is_some() && index >= from && end > value {
            out.push_str(&url[from..value]);
            out.push_str("[REDACTED]");
            from = end;
        }
    }
    out.push_str(&url[from..]);
    out
}

impl std::fmt::Debug for HttpRequest {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let headers: Vec<(&str, &str)> = self
            .headers
            .iter()
            .map(|(name, value)| {
                (name.as_str(), if secret_header(name) { "[REDACTED]" } else { value.as_str() })
            })
            .collect();
        formatter
            .debug_struct("HttpRequest")
            .field("method", &self.method)
            .field("url", &redact_url(&self.url))
            .field("headers", &headers)
            .field("body", &self.body)
            .finish()
    }
}

/// A response body, read chunk by chunk as it arrives.
pub type HttpBody = BoxStream<'static, Result<Vec<u8>, BoxError>>;

/// An HTTP response; its body is read as it arrives.
pub struct HttpResponse {
    /// The status code.
    pub status: u16,
    /// The headers, in order.
    pub headers: Vec<(String, String)>,
    /// The body.
    pub body: HttpBody,
}

impl std::fmt::Debug for HttpResponse {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut response = formatter.debug_struct("HttpResponse");
        response.field("status", &self.status).field("headers", &self.headers);
        response.finish_non_exhaustive()
    }
}

/// The caller's HTTP client and timer, over the client and runtime of its choice: lugos ships
/// none, and reaches the network only through it. The futures are `Send`, so that a
/// multi-threaded executor can drive them; dropping one abandons the request or the wait.
///
/// lugos follows no redirect: a 3xx response is refused as the crate using the transport says.
/// That refusal holds only if the transport returns redirects, as `lugos-provider-http`'s
/// `UreqTransport` does; a transport that follows them hides them, and no crate can tell.
///
/// `lugos_testing`'s `record_replay` and `deny_network` implement this trait. That crate's
/// deprecated `HttpRequest` and `HttpResponse`, the types of its deprecated `Fetch`, are different
/// types with the same names (that response holds its whole body).
pub trait HttpTransport: Send + Sync {
    /// Sends `request` and resolves to its response, whatever its status, once its headers have
    /// arrived; an `Err` when no response arrived (a network error).
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>>;
    /// Waits `ms` milliseconds before a retry.
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()>;
}
