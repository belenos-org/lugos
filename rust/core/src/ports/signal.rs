// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The abort signal: the caller's way to abort a run, and a tool's way to see it.

use futures::FutureExt;
use futures::channel::oneshot;
use futures::future::{self, BoxFuture};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

#[derive(Debug, Default)]
struct Shared {
    aborted: bool,
    waiting: Vec<oneshot::Sender<()>>,
}

/// Fires once, when its [`AbortController`] aborts; a run passes it to its tools. The default
/// signal never fires.
#[derive(Debug, Clone, Default)]
pub struct AbortSignal(Arc<Mutex<Shared>>);

impl AbortSignal {
    fn shared(&self) -> MutexGuard<'_, Shared> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the signal fired.
    #[must_use]
    pub fn is_aborted(&self) -> bool {
        self.shared().aborted
    }

    /// Completes when the signal fires, at once if it already did; never for a signal that
    /// cannot fire.
    pub fn fired(&self) -> BoxFuture<'static, ()> {
        let mut shared = self.shared();
        if shared.aborted {
            return future::ready(()).boxed();
        }
        let (sender, receiver) = oneshot::channel();
        shared.waiting.retain(|waiting| !waiting.is_canceled());
        shared.waiting.push(sender);
        receiver
            .then(|fired| async move {
                if fired.is_err() {
                    future::pending().await
                }
            })
            .boxed()
    }
}

/// Aborts the runs and tools that hold its signal.
#[derive(Debug, Clone, Default)]
pub struct AbortController {
    signal: AbortSignal,
}

impl AbortController {
    /// A controller whose signal has not fired.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Its signal, to pass to a run.
    #[must_use]
    pub fn signal(&self) -> AbortSignal {
        self.signal.clone()
    }

    /// Fires the signal; aborting again does nothing.
    pub fn abort(&self) {
        let mut shared = self.signal.shared();
        shared.aborted = true;
        for waiting in shared.waiting.drain(..) {
            waiting.send(()).ok();
        }
    }
}
