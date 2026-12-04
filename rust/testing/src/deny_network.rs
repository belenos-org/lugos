// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A transport that refuses the network (ADR 0002, section 9; ADR 0018, section 7). Rust lugos
//! reaches the network only through the transport its caller passes, so a denial is that
//! transport: it patches nothing.

use crate::http::{Fetch, HttpRequest, HttpResponse};
use futures::future::BoxFuture;
use lugos_core::BoxError;
use std::sync::{Arc, Mutex, PoisonError};

/// One refused network access.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkAttempt {
    /// The interface used: `fetch`, the one transport of Rust lugos.
    pub api: String,
    /// The URL it tried to reach.
    pub target: String,
}

/// A denial: a transport that refuses every request and records each attempt. Its clones share
/// the attempts.
#[derive(Debug, Clone, Default)]
pub struct NetworkDenial {
    attempts: Arc<Mutex<Vec<NetworkAttempt>>>,
}

/// Returns a denial, to pass as the transport of the code under test. A test checks afterwards
/// that `attempts()` stayed empty, since the code may catch the refusal.
///
/// ```
/// use futures::executor::block_on;
/// use lugos_testing::{Fetch, HttpRequest, deny_network};
///
/// let denial = deny_network();
/// let refused = block_on(denial.fetch(HttpRequest::new("GET", "https://example.invalid/")));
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

impl Fetch for NetworkDenial {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let attempt = NetworkAttempt { api: "fetch".to_owned(), target: request.url };
        let message = format!(
            "denyNetwork: {} to {} refused (tests run offline)",
            attempt.api, attempt.target
        );
        self.attempts.lock().unwrap_or_else(PoisonError::into_inner).push(attempt);
        Box::pin(async move { Err(message.into()) })
    }
}
