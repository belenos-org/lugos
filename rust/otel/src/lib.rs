// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The GenAI spans and metrics of lugos runs, recorded through the caller's own OpenTelemetry
//! objects: [`traced_agent`] wraps an agent, re-yields every event unchanged, and derives from
//! them the spans and metrics of the GenAI semantic conventions ([`GEN_AI_SEMCONV`]).
//!
//! This crate depends on no OpenTelemetry crate. [`Tracer`], [`Span`], [`Meter`], [`Histogram`],
//! [`Counter`] and [`TextMapPropagator`] are traits the caller implements over the objects of its
//! own OpenTelemetry setup; lugos reads no global, starts no exporter and makes no network call.
//! Nothing is recorded without a traced agent, and message content is recorded only with
//! [`Content::Span`].
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::evaluation::{
    Evaluation, EvaluationContent, EvaluationEvent, EvaluationEventOptions, evaluation_event,
};
pub use domain::metrics::MetricAttributes;
pub use domain::spans::{Attributes, Content, GEN_AI_SEMCONV, Prompt, Redact, RedactWhere};
pub use runtime::carrier::{TraceCarrier, trace_carrier};
pub use runtime::telemetry::{
    Counter, Histogram, Meter, Span, SpanKind, TextMapPropagator, Tracer,
};
pub use runtime::traced::{
    CarrierFn, RunAttributesFn, TraceOptions, Traceable, TracedAgent, TracedRun, traced_agent,
};
