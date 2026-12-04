// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The handle of a run: its events and its result.

use crate::domain::events::AgentEvent;
use crate::domain::run_result::RunResult;
use futures::stream::{BoxStream, Fuse, Stream, StreamExt};
use std::pin::Pin;
use std::task::{Context, Poll};

/// A run: poll it as a [`Stream`] for its events, and await [`RunHandle::result`] for its outcome.
/// Nothing runs until it is polled.
pub struct RunHandle {
    events: Fuse<BoxStream<'static, AgentEvent>>,
    seen: Vec<AgentEvent>,
}

impl RunHandle {
    pub(crate) fn new(events: BoxStream<'static, AgentEvent>) -> Self {
        Self {
            events: events.fuse(),
            seen: Vec::new(),
        }
    }

    /// The run's result, folded from its events; awaiting it runs the rest of the run.
    pub async fn result(mut self) -> RunResult {
        while self.next().await.is_some() {}
        RunResult::from_events(&self.seen)
    }
}

impl Stream for RunHandle {
    type Item = AgentEvent;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<AgentEvent>> {
        let this = self.get_mut();
        let polled = this.events.poll_next_unpin(context);
        if let Poll::Ready(Some(event)) = &polled {
            this.seen.push(event.clone());
        }
        polled
    }
}
