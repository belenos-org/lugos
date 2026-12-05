// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The caller's telemetry objects, as traits: the caller implements them over its own
//! OpenTelemetry tracer, meter and propagator. lugos depends on no OpenTelemetry crate.

use crate::domain::metrics::MetricAttributes;
use crate::domain::spans::Attributes;
use std::collections::BTreeMap;

/// The kind of a span: `Client` for a model call, `Internal` for the agent and its tool calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum SpanKind {
    /// OpenTelemetry's `INTERNAL`.
    Internal,
    /// OpenTelemetry's `CLIENT`.
    Client,
}

/// The caller's tracer. Times are milliseconds since the Unix epoch, as the traced agent's clock
/// reads them (`UNIX_EPOCH + Duration::from_millis(at)`).
pub trait Tracer: Send + Sync + 'static {
    /// The caller's context type, such as OpenTelemetry's `Context`.
    type Context: Clone + Send + Sync + 'static;
    /// The caller's span type.
    type Span: Span + 'static;

    /// Starts the span `name` at `start`, with `attributes`, as a child of the span `parent`
    /// holds, or a root span without one. lugos never reads an active or global context.
    fn start_span(
        &self,
        name: &str,
        kind: SpanKind,
        start: u64,
        attributes: &Attributes,
        parent: Option<&Self::Context>,
    ) -> Self::Span;

    /// `parent` (or a root context) with `span` as its span, as OpenTelemetry's `trace.setSpan`.
    fn with_span(&self, parent: Option<&Self::Context>, span: &Self::Span) -> Self::Context;
}

/// A span the caller's tracer started.
pub trait Span: Send {
    /// Sets `attributes` on the span, replacing those of the same keys.
    fn set_attributes(&mut self, attributes: &Attributes);
    /// Sets the span's status to `ERROR`; lugos records no status message.
    fn set_error(&mut self);
    /// Ends the span at `at`.
    fn end(&mut self, at: u64);
}

/// The caller's meter, on which the traced agent creates its instruments once.
pub trait Meter: Send + Sync {
    /// A histogram `name` in `unit`, with the conventions' bucket boundaries as advice.
    fn create_histogram(&self, name: &str, unit: &str, buckets: &[f64]) -> Box<dyn Histogram>;
    /// A counter `name` in `unit`.
    fn create_counter(&self, name: &str, unit: &str) -> Box<dyn Counter>;
}

/// A histogram of the caller's meter.
pub trait Histogram: Send + Sync {
    /// Records `value` with `attributes`.
    fn record(&self, value: f64, attributes: &MetricAttributes);
}

/// A counter of the caller's meter.
pub trait Counter: Send + Sync {
    /// Adds `value` with `attributes`.
    fn add(&self, value: f64, attributes: &MetricAttributes);
}

/// The caller's propagator, such as a W3C Trace Context one, over its context type `C`.
pub trait TextMapPropagator<C>: Send + Sync {
    /// Writes the fields of `context`'s span into `carrier`.
    fn inject(&self, context: &C, carrier: &mut BTreeMap<String, String>);
}
