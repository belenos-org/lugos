// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The work no caller sees: failures reported to the caller's function, and work queued for the
//! caller to drive, since lugos has no executor (ADR 0018, section 7).

use futures::future::{self, BoxFuture};
use futures::stream::{FuturesUnordered, StreamExt};
use lugos_core::ModelStreamPart;
use serde_json::json;
use std::error::Error;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::Poll;

/// Receives each failure that no caller sees: a cache's, or a source's.
pub type ErrorFn = Arc<dyn Fn(&(dyn Error + Send + Sync + 'static)) + Send + Sync>;

/// Passes `error` to `on_error`, if any.
pub(crate) fn report(on_error: Option<&ErrorFn>, error: &(dyn Error + Send + Sync + 'static)) {
    if let Some(on_error) = on_error {
        on_error(error);
    }
}

/// The `error` part of a model call that failed before any port was called: `error`'s text as
/// its message, as the core reads a caller's error, and `request_sent: false`.
pub(crate) fn not_sent(error: &(dyn Error + Send + Sync + 'static)) -> ModelStreamPart {
    let error = json!({ "name": "Error", "message": error.to_string() });
    ModelStreamPart::Error { error, request_sent: Some(false) }
}

/// Locks `mutex`, even after a panic elsewhere: its data stays usable.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Work queued for the caller to drive: a cached model's writes, a prompt cache's revalidations.
#[derive(Default)]
pub(crate) struct Queue(Mutex<FuturesUnordered<BoxFuture<'static, ()>>>);

impl Queue {
    pub(crate) fn push(&self, work: BoxFuture<'static, ()>) {
        lock(&self.0).push(work);
    }

    /// Runs the queued work, and the work queued meanwhile; completes once none is queued.
    pub(crate) fn drain(self: Arc<Self>) -> impl Future<Output = ()> + Send {
        future::poll_fn(move |context| {
            let mut queue = lock(&self.0);
            while let Poll::Ready(Some(())) = queue.poll_next_unpin(context) {}
            if queue.is_empty() { Poll::Ready(()) } else { Poll::Pending }
        })
    }
}
