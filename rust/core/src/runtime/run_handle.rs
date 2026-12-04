// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The handle of a run: its events, its result, and the tool calls it left running.

use crate::domain::events::AgentEvent;
use crate::domain::run_result::RunResult;
use futures::channel::oneshot;
use futures::future::{BoxFuture, Future, FutureExt, poll_fn};
use futures::stream::{Stream, StreamExt};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};

/// Where the run's driver puts each event for the handle to take: the driver waits until it is
/// taken, so the run goes no further than its consumer.
#[derive(Clone, Default)]
pub(crate) struct Emitter(Arc<Mutex<Option<AgentEvent>>>);

impl Emitter {
    fn slot(&self) -> MutexGuard<'_, Option<AgentEvent>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Hands `event` to the consumer and completes once it was taken.
    pub(crate) async fn emit(&self, event: AgentEvent) {
        *self.slot() = Some(event);
        poll_fn(|_| if self.slot().is_some() { Poll::Pending } else { Poll::Ready(()) }).await;
    }
}

/// A run: poll it as a [`Stream`] for its events, and await [`RunHandle::result`] for its outcome.
/// Nothing runs until it is polled, and the run advances only as its events are taken.
///
/// An abort ends the run at once, even while tool calls are still running: lugos has no executor
/// to hand them to, so they move into [`RunHandle::residual`], which the caller drives or drops.
/// Dropping the handle before the run ended drops the run and its tool calls.
pub struct RunHandle {
    driver: Option<BoxFuture<'static, ()>>,
    events: Emitter,
    seen: Vec<AgentEvent>,
    residual: Option<oneshot::Receiver<BoxFuture<'static, ()>>>,
}

impl RunHandle {
    pub(crate) fn new(
        driver: BoxFuture<'static, ()>,
        events: Emitter,
        residual: oneshot::Receiver<BoxFuture<'static, ()>>,
    ) -> Self {
        Self { driver: Some(driver), events, seen: Vec::new(), residual: Some(residual) }
    }

    /// The run's result, folded from its events; awaiting it runs the rest of the run.
    pub async fn result(mut self) -> RunResult {
        while self.next().await.is_some() {}
        RunResult::from_events(&self.seen)
    }

    /// The tool calls still running when the run ended (after an abort, or when the run ended
    /// while other calls of its batch ran): a future that completes once they have all settled,
    /// and discards their outcomes. It first waits for the run to end, so drive it after the run,
    /// on any executor, or drop it, which drops those tool calls. Only the first call gets them.
    pub fn residual(&mut self) -> impl Future<Output = ()> + Send + use<> {
        let receiver = self.residual.take();
        async move {
            if let Some(receiver) = receiver {
                if let Ok(tools) = receiver.await {
                    tools.await;
                }
            }
        }
    }
}

impl Stream for RunHandle {
    type Item = AgentEvent;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<AgentEvent>> {
        let this = self.get_mut();
        if this.driver.as_mut().is_some_and(|driver| driver.poll_unpin(context).is_ready()) {
            this.driver = None;
        }
        match this.events.slot().take() {
            Some(event) => {
                this.seen.push(event.clone());
                Poll::Ready(Some(event))
            }
            None if this.driver.is_none() => Poll::Ready(None),
            None => Poll::Pending,
        }
    }
}
