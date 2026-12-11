// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A transport that refuses the network (ADR 0002, section 9; ADR 0018, section 7). Rust lugos
//! reaches the network only through the transport its caller passes, so a denial is that
//! transport: it patches nothing.

use crate::http::{Fetch, HttpRequest, HttpResponse, through};
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{BoxError, HttpRequest as Request, HttpResponse as Response, HttpTransport};
use std::sync::{Arc, Mutex, PoisonError};

/// One refused network access.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkAttempt {
    /// The interface used: `fetch`, the one transport of Rust lugos.
    pub api: String,
    /// The URL it tried to reach.
    pub target: String,
}

/// A denial: an `HttpTransport` that refuses every request and records each attempt; its `sleep`
/// returns at once. Its clones share the attempts.
#[derive(Debug, Clone, Default)]
pub struct NetworkDenial {
    attempts: Arc<Mutex<Vec<NetworkAttempt>>>,
}

/// Returns a denial, to pass as the transport of the code under test. A test checks afterwards
/// that `attempts()` stayed empty, since the code may catch the refusal.
///
/// ```
/// use futures::executor::block_on;
/// use lugos_core::{HttpRequest, HttpTransport};
/// use lugos_testing::deny_network;
///
/// let denial = deny_network();
/// let request = HttpRequest { url: "https://example.invalid/".into(), ..Default::default() };
/// let refused = block_on(denial.send(request));
/// assert!(refused.is_err());
/// assert_eq!(denial.attempts().len(), 1);
/// ```
pub fn deny_network() -> NetworkDenial {
    NetworkDenial::default()
}

impl NetworkDenial {
    /// The attempts refused so far, in order.
    pub fn attempts(&self) -> Vec<NetworkAttempt> {
        self.attempts.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

impl HttpTransport for NetworkDenial {
    fn send(&self, request: Request) -> BoxFuture<'static, Result<Response, BoxError>> {
        let message = format!("denyNetwork: fetch to {} refused (tests run offline)", request.url);
        let attempt = NetworkAttempt { api: "fetch".to_owned(), target: request.url };
        self.attempts.lock().unwrap_or_else(PoisonError::into_inner).push(attempt);
        future::err(message.into()).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

impl Fetch for NetworkDenial {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        through(self, request)
    }
}
