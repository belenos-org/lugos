// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/carrier.test.ts
//!
//! FR-GOV25 and FR-GOV27 (ADR 0017, section 9): the per-run trace carrier. The carrier is set
//! synchronously by the fold that opens the spans, and read by the caller's callbacks at the
//! moment each model request and tool request is made, with no async context.

mod support;

use futures::executor::block_on;
use futures::stream::BoxStream;
use lugos_core::{ModelPort, ModelRequest, ModelStreamPart, RunOptions, ToolOutput};
use lugos_otel::{TraceCarrier, TraceOptions, trace_carrier, traced_agent};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{Ctx, RecordingTracer, W3c, agent_over, collect, reply, tokens, traceparent, with};

type Headers = BTreeMap<String, String>;

/// A run's own value: its carrier and its label.
struct Session {
    carrier: TraceCarrier<Ctx>,
    label: String,
}

/// What a request saw: the run's label, where it was made and the carrier's headers.
type Seen = Arc<Mutex<Vec<(String, String, Headers)>>>;

/// The run's own model, as a caller builds a provider-http model per run: each model request
/// reads the run's carrier.
struct PerRun {
    session: Arc<Session>,
    seen: Seen,
    inner: lugos_testing::FakeModel,
    step: AtomicUsize,
}

impl ModelPort for PerRun {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let step = self.step.fetch_add(1, Ordering::SeqCst) + 1;
        let (label, headers) = (self.session.label.clone(), self.session.carrier.headers());
        self.seen.lock().expect("unpoisoned").push((label, format!("model {step}"), headers));
        self.inner.stream(request)
    }
}

/// FR-GOV25: given tracedAgent with carrier returning each run's traceCarrier(propagator) from its
/// context, a hand-written W3C propagator, per-run models and tools that read the carrier when
/// their request is made, and two runs made concurrently (feasibility check of ADR 0017 section
/// 9), when each run makes two model calls and a batch of two tool calls, then each model request
/// carries its run's trace id and its chat span as parent, each tool request the agent span, and
/// the runs keep their own trace ids
#[test]
fn each_request_carries_its_run_s_current_span() {
    let tracer = RecordingTracer::default();
    let seen: Seen = Arc::default();
    let remote = |name: &'static str| {
        let seen = Arc::clone(&seen);
        with::<Session>(name, move |ctx| {
            let headers = ctx.context.carrier.headers();
            seen.lock().expect("unpoisoned").push((
                ctx.context.label.clone(),
                name.to_owned(),
                headers,
            ));
            ToolOutput::Value(json!({ "ok": true }))
        })
    };
    let agent =
        agent_over("reader", "prov:mod", vec![], vec![remote("remote_a"), remote("remote_b")], 4);
    let mut options = TraceOptions::new(tracer.clone());
    options.carrier = Some(Arc::new(|run: &RunOptions<Session>| Some(run.context.carrier.clone())));
    let traced = traced_agent(agent, options);
    let propagator = Arc::new(W3c(tracer.clone()));
    let run = |label: &str| {
        let carrier =
            trace_carrier(propagator.clone() as Arc<dyn lugos_otel::TextMapPropagator<Ctx>>);
        let session = Arc::new(Session { carrier, label: label.to_owned() });
        let turns = vec![
            reply(&["Asking."], &[("a", "remote_a", "{}"), ("b", "remote_b", "{}")], tokens()),
            reply(&["Done."], &[], tokens()),
        ];
        let inner = fake_model(turns).with_id("prov:mod");
        let model = PerRun {
            session: Arc::clone(&session),
            seen: Arc::clone(&seen),
            inner,
            step: AtomicUsize::new(0),
        };
        let mut options = RunOptions::shared(session);
        options.model = Some(Arc::new(model));
        futures::StreamExt::collect::<Vec<_>>(traced.run(label, options).expect("the run starts"))
    };
    block_on(futures::future::join(run("one"), run("two")));
    let spans = tracer.spans();

    let mut traces = Vec::new();
    for label in ["one", "two"] {
        let seen = seen.lock().expect("unpoisoned").clone();
        let mine: Vec<&(String, String, Headers)> =
            seen.iter().filter(|each| each.0 == label).collect();
        let mut at: Vec<&str> = mine.iter().map(|each| each.1.as_str()).collect();
        at.sort_unstable();
        assert_eq!(at, ["model 1", "model 2", "remote_a", "remote_b"]);
        let first = traceparent(&mine[0].2);
        assert_eq!(first.as_ref().map(|fields| fields[0].as_str()), Some("00"), "{label}");
        let trace_id = first.map(|fields| fields[1].clone()).unwrap_or_default();
        traces.push(trace_id.clone());
        let of_run: Vec<&support::Recorded> =
            spans.iter().filter(|span| span.trace_id() == trace_id).collect();
        let agent_span =
            of_run.iter().find(|span| span.name == "invoke_agent reader").expect("an agent span");
        let chat = |step: u64| {
            of_run.iter().find(|span| span.attr("lugos.step") == step).expect("a chat span")
        };
        for (_, at, headers) in &mine {
            let parent = match at.strip_prefix("model ") {
                Some(step) => chat(step.parse().expect("a step")),
                None => agent_span,
            };
            let expected = ["00".to_owned(), trace_id.clone(), parent.span_id(), "01".to_owned()];
            assert_eq!(traceparent(headers), Some(expected), "{label} {at}");
        }
        let mut names: Vec<&str> = of_run.iter().map(|span| span.name.as_str()).collect();
        names.sort_unstable();
        let expected = [
            "chat mod",
            "chat mod",
            "execute_tool remote_a",
            "execute_tool remote_b",
            "invoke_agent reader",
        ];
        assert_eq!(names, expected);
    }
    assert_ne!(traces[0], traces[1]);
}

/// A model `prov:mod` that runs `read` at each model request, then replies `Hi.`.
struct Reading(Box<dyn Fn() + Send + Sync>);

impl ModelPort for Reading {
    fn id(&self) -> &str {
        "prov:mod"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        (self.0)();
        fake_model(vec![reply(&["Hi."], &[], tokens())]).stream(request)
    }
}

/// FR-GOV27: given tracedAgent without carrier, a carrier that no run filled and a carrier whose
/// run ended, when a traced run is made and each carrier is read, then the unfilled and ended
/// carriers give {} and the module source calls neither the context nor the propagation global
#[test]
fn a_carrier_outside_its_run_gives_nothing() {
    let tracer = RecordingTracer::default();
    let propagator: Arc<dyn lugos_otel::TextMapPropagator<Ctx>> = Arc::new(W3c(tracer.clone()));
    let unfilled = trace_carrier(Arc::clone(&propagator));
    let ended = trace_carrier(propagator);
    let at_model: Arc<Mutex<Vec<Headers>>> = Arc::default();

    let (reading, unread) = (Arc::clone(&at_model), unfilled.clone());
    let model =
        Reading(Box::new(move || reading.lock().expect("unpoisoned").push(unread.headers())));
    let agent = support::agent_with("reader", "prov:mod", vec![], 2, |_| {});
    let mut options = RunOptions::<()>::default();
    options.model = Some(Arc::new(model));
    collect(
        traced_agent(agent, TraceOptions::new(tracer.clone())).run("Hi", options).expect("starts"),
    );
    assert_eq!(*at_model.lock().expect("unpoisoned"), [Headers::new()]);
    assert_eq!(unfilled.headers(), Headers::new());

    let during: Arc<Mutex<Headers>> = Arc::default();
    let (writing, read) = (Arc::clone(&during), ended.clone());
    let model = Reading(Box::new(move || *writing.lock().expect("unpoisoned") = read.headers()));
    let agent = support::agent_with("reader", "prov:mod", vec![], 2, |_| {});
    let mut trace = TraceOptions::new(tracer);
    let filled = ended.clone();
    trace.carrier = Some(Arc::new(move |_: &RunOptions<()>| Some(filled.clone())));
    let mut options = RunOptions::<()>::default();
    options.model = Some(Arc::new(model));
    collect(traced_agent(agent, trace).run("Hi", options).expect("starts"));
    let during = during.lock().expect("unpoisoned").clone();
    assert_eq!(traceparent(&during).map(|fields| fields[0].clone()), Some("00".to_owned()));
    assert_eq!(ended.headers(), Headers::new());

    // No global context or propagation API: the carrier is set by the fold, never made active, and
    // the crate holds no global (`static`, `thread_local!`) for one to live in.
    let mut folders = vec![std::path::PathBuf::from(format!("{}/src", env!("CARGO_MANIFEST_DIR")))];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).expect("a source folder") {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                folders.push(path);
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("a source file");
            assert!(
                !text.split_whitespace().any(|word| word == "static"),
                "{path:?} holds a static"
            );
            for global in ["thread_local!", "OnceLock", "LazyLock"] {
                assert!(!text.contains(global), "{path:?} holds {global}");
            }
        }
    }
}
