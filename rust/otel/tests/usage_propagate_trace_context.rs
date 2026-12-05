// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/propagate-trace-context.test.ts
//!
//! Task: put the run's trace context on your own outbound requests (model, remote agent, MCP).
//! Each run gets its own `TraceCarrier`, built on your propagator and passed in the run context;
//! the traced agent fills it as the run's spans open and close, and your request callbacks read
//! its `headers()`. A carrier outside a run gives nothing. The propagator below is a minimal W3C
//! Trace Context one over the test's recording tracer; in production, implement
//! `TextMapPropagator` over the one your OpenTelemetry setup already uses.

mod support;

use futures::executor::block_on;
use futures::stream::BoxStream;
use lugos_core::{ModelPort, ModelRequest, ModelStreamPart, RunOptions};
use lugos_otel::{TextMapPropagator, TraceCarrier, TraceOptions, trace_carrier, traced_agent};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use support::{Ctx, RecordingTracer, W3c, agent_with, turn};

struct Session {
    carrier: TraceCarrier<Ctx>,
}

/// A model built per run: its requests read the run's carrier, as provider-http's `headers`
/// option would (`headers: Arc::new(move || carrier.headers())`).
struct PerRun {
    carrier: TraceCarrier<Ctx>,
    sent: Arc<Mutex<Vec<BTreeMap<String, String>>>>,
}

impl ModelPort for PerRun {
    fn id(&self) -> &str {
        "demo:demo-model"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.sent.lock().expect("unpoisoned").push(self.carrier.headers());
        let hello = turn(json!([
            { "type": "text-delta", "delta": "Hello." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ]));
        fake_model(vec![hello]).stream(request)
    }
}

/// given a run whose context holds a traceCarrier that tracedAgent fills, when the run's model
/// makes its request, then the request reads the traceparent of the run's chat span, and the
/// carrier gives {} before and after the run
#[test]
fn a_request_reads_the_traceparent_of_its_run_s_chat_span() {
    let tracer = RecordingTracer::default();
    let sent = Arc::new(Mutex::new(Vec::new()));
    let mut options = TraceOptions::new(tracer.clone());
    options.carrier = Some(Arc::new(|run: &RunOptions<Session>| Some(run.context.carrier.clone())));
    let agent = traced_agent(agent_with("support", "demo:demo-model", vec![], 1, |_| {}), options);

    let propagator: Arc<dyn TextMapPropagator<Ctx>> = Arc::new(W3c(tracer.clone()));
    let carrier = trace_carrier(propagator);
    assert!(carrier.headers().is_empty()); // no run has filled it yet
    let mut run = RunOptions::new(Session { carrier: carrier.clone() });
    run.model = Some(Arc::new(PerRun { carrier: carrier.clone(), sent: Arc::clone(&sent) }));
    block_on(agent.run("Hi", run).expect("the run starts").result());
    assert!(carrier.headers().is_empty()); // the run ended: nothing to propagate

    let chat = tracer.only("chat demo-model");
    let traceparent = format!("00-{}-{}-01", chat.trace_id(), chat.span_id());
    let expected = BTreeMap::from([("traceparent".to_owned(), traceparent)]);
    assert_eq!(*sent.lock().expect("unpoisoned"), [expected]);
}
