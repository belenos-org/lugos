// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The otel fixtures of `conformance/fixtures/otel/` (ADR 0018, section 13; FR-LANG30): each run of
//! `setup`, traced through the hand-written recording tracer and meter, gives the fixture's span
//! tree (parent links, times, attributes, statuses), its instruments and its measurements, compared
//! as canonical JSON.

mod support;

use lugos_core::{ToolError, ToolOutput};
use lugos_otel::{Content, Prompt, TraceOptions, traced_agent};
use lugos_testing::{canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{RecordingMeter, RecordingTracer, agent_with, collect, turn, with};

const CASES: [&str; 3] = ["tool-then-text", "tool-error-with-content", "model-stream-cut"];

fn fixture(name: &str) -> Value {
    let path =
        format!("{}/../../conformance/fixtures/otel/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    serde_json::from_str(&text).expect("the fixture is JSON")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().expect("a string")
}

/// The run of `setup.run` traced with `setup.trace`: its spans, instruments and measurements.
fn traced(setup: &Value) -> (Value, Value, Value) {
    let run = &setup["run"];
    let turns = run["model"]["turns"].as_array().expect("turns").iter().cloned().map(turn);
    let tools = run["tools"].as_array().expect("tools").iter().map(|tool| {
        let calls = tool["calls"].clone();
        with::<()>(text(tool, "name"), move |ctx| {
            let outcome = &calls[&ctx.call_id];
            match outcome.get("error") {
                Some(error) => ToolOutput::Error(ToolError::new(
                    serde_json::from_value(error["code"].clone()).expect("a tool error code"),
                    text(error, "message"),
                )),
                None => ToolOutput::Value(outcome["value"].clone()),
            }
        })
    });
    let clock = |value: &Value| {
        fixed_clock(value["start"].as_u64().expect("start"), value["step"].as_u64().expect("step"))
    };
    let agent = agent_with(
        text(&run["agent"], "name"),
        text(&run["model"], "id"),
        turns.collect(),
        run["agent"]["budget"]["maxSteps"].as_u64().expect("maxSteps"),
        |options| {
            options.instructions = run["agent"]["instructions"].as_str().map(str::to_owned);
            options.tools = tools.collect();
            options.clock = Some(Arc::new(clock(&run["clock"])));
            options.ids = Some(Arc::new(sequential_ids(text(&run["ids"], "prefix"))));
        },
    );

    let trace = &setup["trace"];
    let tracer = RecordingTracer::default();
    let meter = RecordingMeter::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(clock(&trace["clock"])));
    if trace["content"] == "span" {
        options.content = Content::Span;
    }
    options.agent_id = trace["agentId"].as_str().map(str::to_owned);
    if let Some(prompt) = trace.get("prompt") {
        let (name, version) = (text(prompt, "name").to_owned(), text(prompt, "version").to_owned());
        options.prompt = Some(Prompt { name, version });
    }
    if let Some(attributes) = trace["runAttributes"].as_object().cloned() {
        options.run_attributes = Some(Arc::new(move |_| attributes.clone()));
    }
    if trace["meter"] == true {
        options.meter = Some(Arc::new(meter.clone()));
    }
    let agent = traced_agent(agent, options);
    collect(agent.run(text(run, "input"), Default::default()).expect("the run starts"));

    let spans = tracer.spans().iter().map(support::Recorded::json).collect();
    let instruments = meter
        .created()
        .iter()
        .map(|each| {
            json!({ "name": each.name, "kind": each.kind, "unit": each.unit, "buckets": each.buckets })
        })
        .collect();
    let measurements = meter.measured().iter().map(support::Measured::json).collect();
    (Value::Array(spans), Value::Array(instruments), Value::Array(measurements))
}

/// FR-LANG33: given each otel fixture's run and trace options, when the run is traced through the
/// recording tracer and meter, then its spans, instruments and measurements equal the fixture's
#[test]
fn each_otel_fixture_is_reproduced() {
    for name in CASES {
        let file = fixture(name);
        let setup: Value = serde_json::from_str(text(&file, "setup")).expect("setup is JSON");

        let (spans, instruments, measurements) = traced(&setup);

        assert_eq!(canonical(&spans), text(&file, "spans"), "{name}: spans");
        assert_eq!(canonical(&instruments), text(&file, "instruments"), "{name}: instruments");
        assert_eq!(canonical(&measurements), text(&file, "measurements"), "{name}: measurements");
    }
}
