// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The first HTTP types of the test helpers, kept for compatibility: `record_replay` and
//! `deny_network` are a `lugos_core::HttpTransport` (follow-up `lugos-9tm.13`).

use futures::TryStreamExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, HttpTransport};

/// An HTTP request: its method, URL, headers in order, and body. Its `Debug` output is
/// `lugos_core::HttpRequest`'s, which shows the value of a secret header as `[REDACTED]`.
#[deprecated(note = "use lugos_core::HttpRequest and lugos_core::HttpTransport")]
#[derive(Clone, PartialEq, Eq, Default)]
pub struct HttpRequest {
    /// The method, such as `GET` or `POST`.
    pub method: String,
    /// The absolute URL, with its query.
    pub url: String,
    /// The headers, in the order they are sent.
    pub headers: Vec<(String, String)>,
    /// The body's bytes; empty for none.
    pub body: Vec<u8>,
}

impl std::fmt::Debug for HttpRequest {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self { method, url, headers, body } = self.clone();
        lugos_core::HttpRequest { method, url, headers, body }.fmt(formatter)
    }
}

/// An HTTP response, with its whole body.
#[deprecated(note = "use lugos_core::HttpResponse and lugos_core::HttpTransport")]
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HttpResponse {
    /// The status code.
    pub status: u16,
    /// The headers, in order.
    pub headers: Vec<(String, String)>,
    /// The body's bytes.
    pub body: Vec<u8>,
}

/// The value of the first header named `name`, compared without case.
pub(crate) fn find<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
}

impl HttpRequest {
    /// A request with no header and no body.
    pub fn new(method: &str, url: &str) -> Self {
        Self { method: method.to_owned(), url: url.to_owned(), ..Self::default() }
    }

    /// The request with one more header.
    #[must_use]
    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_owned(), value.to_owned()));
        self
    }

    /// The request with `body`.
    #[must_use]
    pub fn with_body(mut self, body: impl Into<Vec<u8>>) -> Self {
        self.body = body.into();
        self
    }

    /// The value of the header `name`, compared without case.
    pub fn header(&self, name: &str) -> Option<&str> {
        find(&self.headers, name)
    }
}

impl HttpResponse {
    /// The value of the header `name`, compared without case.
    pub fn header(&self, name: &str) -> Option<&str> {
        find(&self.headers, name)
    }

    /// The body as text, with invalid UTF-8 replaced.
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// Sends an HTTP request, as the reference's `Fetch`. A closure from [`HttpRequest`] to a boxed
/// future implements it. Dropping the returned future abandons the request.
#[deprecated(note = "use lugos_core::HttpTransport")]
pub trait Fetch: Send + Sync {
    /// Sends `request` and resolves to its response.
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>>;
}

impl<F> Fetch for F
where
    F: Fn(HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> + Send + Sync,
{
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self(request)
    }
}

/// What a [`Fetch`] resolves to.
type Fetched = BoxFuture<'static, Result<HttpResponse, BoxError>>;

/// Sends `request` through `transport` and reads the response's body whole: the [`Fetch`] of
/// `record_replay` and `deny_network`, and their record-mode `transport`.
pub(crate) fn through(transport: &dyn HttpTransport, request: HttpRequest) -> Fetched {
    let HttpRequest { method, url, headers, body } = request;
    let sent = transport.send(lugos_core::HttpRequest { method, url, headers, body });
    Box::pin(async move {
        let lugos_core::HttpResponse { status, headers, body } = sent.await?;
        Ok(HttpResponse { status, headers, body: body.try_concat().await? })
    })
}
