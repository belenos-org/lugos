// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The work no caller sees: failures reported to the caller's function, and work queued for the
//! caller to drive, since lugos has no executor (ADR 0018, section 7).

use futures::future::{self, BoxFuture};
use futures::stream::{FuturesUnordered, StreamExt};
use futures::task::{self, ArcWake};
use lugos_core::ModelStreamPart;
use serde_json::json;
use std::error::Error;
use std::mem;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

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

/// The tasks driving a queue. Queued work wakes them all, so none waits on work another polled;
/// they are woken outside the lock, since one may be the queue's own waker.
#[derive(Default)]
struct Drivers(Mutex<Vec<Waker>>);

impl ArcWake for Drivers {
    fn wake_by_ref(drivers: &Arc<Self>) {
        let woken = mem::take(&mut *lock(&drivers.0));
        woken.into_iter().for_each(Waker::wake);
    }
}

/// Work queued for the caller to drive: a cached model's writes, a prompt cache's revalidations.
/// `push` never waits on queued work: one driver at a time polls it, outside the queue's lock.
#[derive(Default)]
pub(crate) struct Queue {
    queued: Mutex<Vec<BoxFuture<'static, ()>>>,
    running: futures::lock::Mutex<FuturesUnordered<BoxFuture<'static, ()>>>,
    drivers: Arc<Drivers>,
}

impl Queue {
    pub(crate) fn push(&self, work: BoxFuture<'static, ()>) {
        lock(&self.queued).push(work);
        ArcWake::wake_by_ref(&self.drivers);
    }

    /// Runs the queued work, and the work queued meanwhile; completes once none is queued. A
    /// driver that finds another polling waits to be woken by it.
    pub(crate) fn drain(self: Arc<Self>) -> impl Future<Output = ()> + Send {
        future::poll_fn(move |context| {
            let mut drivers = lock(&self.drivers.0);
            if !drivers.iter().any(|driver| driver.will_wake(context.waker())) {
                drivers.push(context.waker().clone());
            }
            drop(drivers);
            let Some(mut running) = self.running.try_lock() else { return Poll::Pending };
            let waker = task::waker(Arc::clone(&self.drivers));
            let mut polled = Poll::Ready(Some(()));
            while polled == Poll::Ready(Some(())) {
                running.extend(mem::take(&mut *lock(&self.queued)));
                polled = running.poll_next_unpin(&mut Context::from_waker(&waker));
            }
            let done = running.is_empty() && lock(&self.queued).is_empty();
            drop(running);
            if done {
                ArcWake::wake_by_ref(&self.drivers)
            }
            if done { Poll::Ready(()) } else { Poll::Pending }
        })
    }
}
