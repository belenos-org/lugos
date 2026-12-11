// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The post that retries the caller's HTTP transport; the transport and its types live in
//! `lugos-core` (ADR 0027, §2).

use crate::mapping::retry::retry_delay;
use futures::TryStreamExt;
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use std::future::Future;

/// A failed attempt: no response (`status` 0, with the transport's `cause`), or a response that
/// is not 2xx, with its body's text.
#[derive(Debug)]
pub struct Attempt {
    /// The status, or 0 when no response arrived.
    pub status: u16,
    /// The body's text; `""` when it could not be read.
    pub body: String,
    /// The `retry-after` header.
    pub retry_after: Option<String>,
    /// Whether the response said `x-should-retry: false`, which makes the failure final.
    pub no_retry: bool,
    /// The transport's error, when no response arrived.
    pub cause: Option<BoxError>,
}

/// A post that failed: the caller's failure, and whether any request of it was sent.
#[derive(Debug)]
pub struct Failed<E> {
    /// The failure of the request's building, or of the last attempt.
    pub failure: E,
    /// Whether a request was sent.
    pub request_sent: bool,
}

/// The value of the first header named `name`, compared without case.
fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
}

/// The attempt of a response that is not 2xx; a body that cannot be read counts as empty.
async fn attempt_of(response: HttpResponse) -> Attempt {
    let retry_after = header(&response.headers, "retry-after").map(str::to_owned);
    // The header's `false` makes the failure final; its `true` is ignored (ADR 0015, section 5).
    let no_retry = header(&response.headers, "x-should-retry").is_some_and(|v| v.trim() == "false");
    let chunks: Result<Vec<Vec<u8>>, BoxError> = response.body.try_collect().await;
    let body = chunks.map(|chunks| String::from_utf8_lossy(&chunks.concat()).into_owned());
    Attempt {
        status: response.status,
        body: body.unwrap_or_default(),
        retry_after,
        no_retry,
        cause: None,
    }
}

/// Sends the request `request` builds at each attempt, so that credentials are resolved each time,
/// and resolves to the first 2xx response. A failed attempt becomes the caller's failure through
/// `failure`, which also tells whether it is retryable: it is retried after the transport's
/// `sleep` for [`retry_delay`] while fewer than `max_retries` retries were made, `random` giving
/// the jitter. A request that cannot be built ends the post; `request_sent` then tells whether an
/// earlier attempt was sent. Dropping the future abandons the post.
pub async fn post<E, B: Future<Output = Result<HttpRequest, E>> + Send>(
    transport: &dyn HttpTransport,
    max_retries: u32,
    random: &(dyn Fn() -> f64 + Sync),
    mut request: impl FnMut() -> B + Send,
    mut failure: impl FnMut(Attempt) -> (E, bool) + Send,
) -> Result<HttpResponse, Failed<E>> {
    let mut retries = 0;
    loop {
        let built =
            request().await.map_err(|failure| Failed { failure, request_sent: retries > 0 })?;
        let attempt = match transport.send(built).await {
            Ok(response) if (200..300).contains(&response.status) => return Ok(response),
            Ok(response) => attempt_of(response).await,
            Err(cause) => Attempt {
                status: 0,
                body: String::new(),
                retry_after: None,
                no_retry: false,
                cause: Some(cause),
            },
        };
        let retry_after = attempt.retry_after.clone();
        let (failure, retryable) = failure(attempt);
        if !retryable || retries >= max_retries {
            return Err(Failed { failure, request_sent: true });
        }
        transport.sleep(retry_delay(retries, retry_after.as_deref(), random())).await;
        retries += 1;
    }
}
