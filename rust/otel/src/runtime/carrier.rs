// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The per-run trace carrier (ADR 0017, section 9): the caller's propagator writes the context the
//! traced agent set, for the caller's own requests. No global context or propagator is read.

use super::telemetry::TextMapPropagator;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

/// One run's carrier. [`TraceCarrier::headers`] gives what the propagator writes for the run's
/// current span: the open `chat` span, else the agent span; nothing before the run fills it and
/// after it ends. [`TraceCarrier::set`] is the traced agent's. Its clones share one carrier, which
/// serves one run at a time.
pub struct TraceCarrier<C> {
    propagator: Arc<dyn TextMapPropagator<C>>,
    current: Arc<Mutex<Option<C>>>,
}

impl<C> Clone for TraceCarrier<C> {
    fn clone(&self) -> Self {
        Self { propagator: Arc::clone(&self.propagator), current: Arc::clone(&self.current) }
    }
}

impl<C> TraceCarrier<C> {
    /// The fields the propagator writes for the current span; empty without one.
    #[must_use]
    pub fn headers(&self) -> BTreeMap<String, String> {
        let mut headers = BTreeMap::new();
        let current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(context) = current.as_ref() {
            self.propagator.inject(context, &mut headers);
        }
        headers
    }

    /// Sets the context of the run's current span, or none.
    pub fn set(&self, context: Option<C>) {
        *self.current.lock().unwrap_or_else(PoisonError::into_inner) = context;
    }
}

/// A carrier writing through `propagator`, the caller's.
pub fn trace_carrier<C>(propagator: Arc<dyn TextMapPropagator<C>>) -> TraceCarrier<C> {
    TraceCarrier { propagator, current: Arc::new(Mutex::new(None)) }
}
