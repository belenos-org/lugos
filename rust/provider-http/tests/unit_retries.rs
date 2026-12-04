// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Retries through the caller's `sleep`: the reference's `post` (one request per attempt, built
//! again each time, retried while the failure is retryable and retries remain, waiting the
//! delay of `retryDelay`) and `retryDelay` itself (500 ms doubled per attempt up to 8 s, minus up
//! to 25 % of jitter, or the server's `Retry-After` up to 60 s).

mod support;

use futures::executor::block_on;
use futures::future;
use lugos_provider_http::internal::{Attempt, Failed, post, retry_delay};
use lugos_provider_http::{HttpRequest, HttpResponse};
use support::{Answer, Scripted, chunked, reply};

/// The reference's retryable statuses: none (0), 408, 409, 429 and 5xx.
fn retryable(status: u16) -> bool {
    matches!(status, 0 | 408 | 409 | 429) || status >= 500
}

/// The failure of an attempt as the tests classify it, with its retryability.
fn classify(attempt: Attempt) -> (Attempt, bool) {
    let again = retryable(attempt.status) && !attempt.no_retry;
    (attempt, again)
}

/// A synchronous build as the asynchronous one `post` takes.
fn ready<T>(mut build: impl FnMut() -> T) -> impl FnMut() -> future::Ready<T> {
    move || future::ready(build())
}

fn request() -> Result<HttpRequest, Attempt> {
    Ok(HttpRequest {
        method: "POST".into(),
        url: "https://h.invalid/v1/x".into(),
        ..Default::default()
    })
}

/// Posts through `transport` with two retries and no jitter.
fn posted(transport: &Scripted) -> Result<HttpResponse, Failed<Attempt>> {
    block_on(post(transport, 2, &|| 0.0, ready(request), classify))
}

/// Retries wait 0.5 s doubled per attempt, capped at 8 s, minus up to a quarter of jitter
#[test]
fn backoff_with_jitter() {
    assert_eq!(retry_delay(0, None, 0.0), 500);
    assert_eq!(retry_delay(1, None, 0.0), 1000);
    assert_eq!(retry_delay(4, None, 0.0), 8000);
    assert_eq!(retry_delay(40, None, 0.0), 8000);
    assert_eq!(retry_delay(0, None, 0.5), 438);
    assert_eq!(retry_delay(4, None, 0.999), 6002);
}

/// A Retry-After in seconds up to 60 s is honoured; any other value falls back to the backoff
#[test]
fn retry_after_in_seconds() {
    assert_eq!(retry_delay(0, Some("2"), 0.0), 2000);
    assert_eq!(retry_delay(3, Some(" 1.5 "), 0.0), 1500);
    assert_eq!(retry_delay(0, Some("60"), 0.0), 60_000);
    assert_eq!(retry_delay(0, Some("0"), 0.5), 0);
    for ignored in ["61", "-1", "1.", "abc", "", "Wed, 21 Oct 2026 07:28:00 GMT"] {
        assert_eq!(retry_delay(1, Some(ignored), 0.0), 1000, "{ignored:?}");
    }
}

/// A retryable failure is sent again after the caller's sleep, until a 2xx response
#[test]
fn retried_until_success() {
    let transport = Scripted::new(vec![
        reply(503, &[], "busy"),
        reply(429, &[("retry-after", "2")], ""),
        reply(200, &[], "ok"),
    ]);
    let response = posted(&transport).expect("the third attempt succeeds");
    assert_eq!(response.status, 200);
    assert_eq!(transport.requests().len(), 3);
    assert_eq!(transport.sleeps(), vec![500, 2000]);
}

/// Once the retries are spent, the last attempt's failure is returned, its request sent
#[test]
fn retries_spent() {
    let transport = Scripted::new(vec![
        reply(500, &[], "a"),
        reply(502, &[], "b"),
        reply(503, &[("retry-after", "7")], "{\"error\":{}}"),
        reply(200, &[], "never"),
    ]);
    let failed = posted(&transport).expect_err("three failures");
    assert!(failed.request_sent);
    assert_eq!((failed.failure.status, failed.failure.body.as_str()), (503, "{\"error\":{}}"));
    assert_eq!(failed.failure.retry_after.as_deref(), Some("7"));
    assert_eq!(transport.requests().len(), 3);
    assert_eq!(transport.sleeps(), vec![500, 1000]);
}

/// A failure that is not retryable, or a response saying `x-should-retry: false`, is final
#[test]
fn final_failures() {
    let transport = Scripted::new(vec![reply(400, &[], "bad")]);
    assert_eq!(posted(&transport).expect_err("final").failure.status, 400);
    assert_eq!((transport.requests().len(), transport.sleeps().len()), (1, 0));
    let transport = Scripted::new(vec![reply(503, &[("X-Should-Retry", " false ")], "")]);
    let failed = posted(&transport).expect_err("final");
    assert!(failed.failure.no_retry);
    assert_eq!((transport.requests().len(), transport.sleeps().len()), (1, 0));
    let transport =
        Scripted::new(vec![reply(503, &[("x-should-retry", "true")], ""), reply(204, &[], "")]);
    assert_eq!(posted(&transport).expect("retried").status, 204);
}

/// A transport error is an attempt with status 0 and its cause, retried like a 5xx; a body that
/// cannot be read is empty
#[test]
fn transport_errors() {
    let transport =
        Scripted::new(vec![Answer::Fail("connection reset".into()), reply(200, &[], "")]);
    assert_eq!(posted(&transport).expect("retried").status, 200);
    let transport =
        Scripted::new(std::iter::repeat_with(|| Answer::Fail("refused".into())).take(3).collect());
    let failed = posted(&transport).expect_err("three failures");
    assert_eq!(failed.failure.status, 0);
    assert_eq!(failed.failure.cause.expect("a cause").to_string(), "refused");
    let unreadable = Answer::Reply { status: 404, headers: Vec::new(), chunks: Vec::new() };
    let transport = Scripted::new(vec![unreadable]);
    assert_eq!(posted(&transport).expect_err("final").failure.body, "");
    let transport = Scripted::new(vec![chunked(404, &[b"not ", b"found"])]);
    assert_eq!(posted(&transport).expect_err("final").failure.body, "not found");
}

/// The request is built again at each attempt; a build that fails ends the post, which sent a
/// request only if an earlier attempt did
#[test]
fn request_built_at_each_attempt() {
    let transport = Scripted::new(vec![reply(503, &[], ""), reply(200, &[], "")]);
    let mut built = 0;
    let counted = || {
        built += 1;
        request()
    };
    assert!(block_on(post(&transport, 2, &|| 0.0, ready(counted), classify)).is_ok());
    assert_eq!(built, 2);
    let refused = || {
        Err::<HttpRequest, _>(Attempt {
            status: 1,
            body: String::new(),
            retry_after: None,
            no_retry: false,
            cause: None,
        })
    };
    let failed =
        block_on(post(&transport, 2, &|| 0.0, ready(refused), classify)).expect_err("not built");
    assert_eq!((failed.failure.status, failed.request_sent), (1, false));
    let transport = Scripted::new(vec![reply(503, &[], "")]);
    let mut attempts = 0;
    let second_refused = || {
        attempts += 1;
        if attempts == 1 {
            request()
        } else {
            Err(Attempt {
                status: 2,
                body: String::new(),
                retry_after: None,
                no_retry: false,
                cause: None,
            })
        }
    };
    let failed = block_on(post(&transport, 2, &|| 0.0, ready(second_refused), classify))
        .expect_err("not built");
    assert_eq!((failed.failure.status, failed.request_sent), (2, true));
}
