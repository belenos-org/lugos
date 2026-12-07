// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A port that waits for the caller's rate limiter.

use super::report::not_sent;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage};
use std::sync::Arc;

/// What a limiter's `acquire` may return: called exactly once, when the stream ends or is
/// dropped.
pub type Release = Box<dyn FnOnce() + Send>;

/// The caller's limiter. lugos sets no rate, bucket, estimate or wait policy.
pub trait RateLimiter: Send + Sync {
    /// Completes when the model call may start, with an optional [`Release`]; a failure ends the
    /// model call before the port is called. Dropping the stream drops this future.
    fn acquire<'a>(
        &'a self,
        request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<Release>, BoxError>>;

    /// Receives a `finish` part's usage, when it has one, before that part is yielded.
    fn record(&self, usage: &ReportedUsage, request: &ModelRequest) {
        let _ = (usage, request);
    }
}

/// A port that waits for its limiter; see [`rate_limited`].
#[derive(Clone)]
pub struct RateLimited {
    port: Arc<dyn ModelPort>,
    limiter: Arc<dyn RateLimiter>,
}

/// A port that waits for `limiter.acquire` before calling `port`, and calls the release it
/// returns exactly once: when the stream ends in any way, or when it is dropped (a Rust model
/// call's abort), whichever comes first. A failed `acquire` yields one `error` part with
/// `request_sent: false`. `id` is the port's.
pub fn rate_limited(port: Arc<dyn ModelPort>, limiter: Arc<dyn RateLimiter>) -> RateLimited {
    RateLimited { port, limiter }
}

/// The slot a model call holds: its release runs when the slot is dropped, which happens once,
/// when the stream ends or is dropped (divergence D-36).
struct Slot(Option<Release>);

impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(release) = self.0.take() {
            release();
        }
    }
}

impl ModelPort for RateLimited {
    fn id(&self) -> &str {
        self.port.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let (port, limiter) = (Arc::clone(&self.port), Arc::clone(&self.limiter));
        let started = async move {
            let slot = match limiter.acquire(&request).await {
                Ok(release) => Slot(release),
                Err(error) => return stream::once(async move { not_sent(error.as_ref()) }).boxed(),
            };
            let parts = port.stream(request.clone());
            let state = (parts, slot, limiter, request);
            // The state, and so the slot, is dropped when the inner stream ends.
            stream::unfold(state, |(mut parts, slot, limiter, request)| async move {
                let part = parts.next().await?;
                if let ModelStreamPart::Finish { usage: Some(usage), .. } = &part {
                    limiter.record(usage, &request);
                }
                Some((part, (parts, slot, limiter, request)))
            })
            .boxed()
        };
        stream::once(started).flatten().boxed()
    }
}
