// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/tool-name-cardinality.test.ts
//!
//! A tool name the model made up stays out of span names and metric labels (`lugos-9tm.6`). For
//! a call refused as unknown_tool or tool_not_offered, the span is named `execute_tool` and
//! `gen_ai.tool.name` is `_OTHER` on the span and on `gen_ai.execute_tool.duration`, so that span
//! names and metric series stay bounded; the name the model gave is recorded, as
//! `lugos.tool.requested_name`, only with `Content::Span`.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future;
use lugos_core::{Middleware, RunOptions};
use lugos_otel::{Content, TraceOptions, traced_agent};
use lugos_testing::seeded_random;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::Arc;
use support::{RecordingMeter, RecordingTracer, agent_with, reply, tokens, tool};

const TOOL_DURATION: &str = "gen_ai.execute_tool.duration";

fn only_a() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(|_, mut request| {
        request.tools.retain(|spec| spec.name == "a");
        future::ready(Ok(request)).boxed()
    }));
    middleware
}

/// An agent with tools a and b, offering only a, whose model calls `names`, then answers.
fn calling(names: &[&str]) -> lugos_core::Agent {
    let ids: Vec<String> = (1..=names.len()).map(|index| format!("c{index}")).collect();
    let calls: Vec<(&str, &str, &str)> =
        names.iter().zip(&ids).map(|(name, id)| (id.as_str(), *name, "{}")).collect();
    let turns = vec![reply(&[], &calls, tokens()), reply(&["Done."], &[], tokens())];
    agent_with("reader", "prov:mod", turns, 3, |options| {
        options.tools = vec![tool("a"), tool("b")];
        options.middleware = vec![only_a()];
    })
}

fn run(names: &[&str], content: Content, tracer: &RecordingTracer, meter: &RecordingMeter) {
    let mut options = TraceOptions::new(tracer.clone());
    options.meter = Some(Arc::new(meter.clone()));
    options.content = content;
    let traced = traced_agent(calling(names), options);
    let run = traced.run("Go", RunOptions::default()).expect("a run");
    block_on(run.result());
}

/// given a model that calls a, a tool b that the step did not offer and a made-up tool, when the
/// run is traced with a meter and content 'none', then the refused calls' spans are named
/// execute_tool with gen_ai.tool.name _OTHER and their error code, their durations are labelled
/// _OTHER, and no span or measurement holds the made-up name; with content 'span' it is recorded
/// as lugos.tool.requested_name
#[test]
fn refused_tool_names_are_bounded() {
    for content in [Content::None, Content::Span] {
        let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
        run(&["a", "b", "secret_tool_9"], content, &tracer, &meter);
        let tools = tracer.named("execute_tool");
        let by_call = |id: &str| {
            tools.iter().find(|span| span.attr("gen_ai.tool.call.id") == json!(id)).cloned()
        };
        let first = by_call("c1").expect("the call to a");
        assert_eq!(first.name, "execute_tool a");
        assert_eq!(first.attr("gen_ai.tool.name"), "a");
        for (id, code, requested) in
            [("c2", "tool_not_offered", "b"), ("c3", "unknown_tool", "secret_tool_9")]
        {
            let span = by_call(id).expect("a refused call");
            assert_eq!(span.name, "execute_tool", "{id}");
            assert_eq!(span.attr("gen_ai.tool.name"), "_OTHER", "{id}");
            assert_eq!(span.attr("error.type"), code, "{id}");
            let expected = if content == Content::Span { json!(requested) } else { Value::Null };
            assert_eq!(span.attr("lugos.tool.requested_name"), expected, "{id}");
        }
        let mut labels: Vec<String> = meter
            .of(TOOL_DURATION)
            .iter()
            .map(|each| each.attributes.get("gen_ai.tool.name").cloned().unwrap_or_default())
            .collect();
        labels.sort();
        assert_eq!(labels, ["_OTHER", "_OTHER", "a"]);
        if content == Content::None {
            let spans: Vec<Value> =
                tools.iter().map(|span| json!([span.name, span.attributes])).collect();
            let measured: Vec<Value> = meter.measured().iter().map(|each| each.json()).collect();
            assert!(!json!([spans, measured]).to_string().contains("secret_tool_9"));
        }
    }
}

/// given 50 runs whose model calls a random made-up tool name, when they are traced with a meter,
/// then the tool spans have one name and the tool durations one label set
#[test]
fn random_tool_names_keep_one_span_name_and_one_label_set() {
    let mut random = seeded_random(9);
    let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
    for _ in 0..50 {
        let length = random.int(1, 64);
        let name: String = (0..length)
            .map(|_| char::from_u32(random.int(33, 126) as u32).unwrap_or('?'))
            .collect();
        run(&[&format!("x{name}")], Content::None, &tracer, &meter);
    }
    let names: BTreeSet<String> = tracer
        .spans()
        .into_iter()
        .filter(|span| !span.attr("gen_ai.tool.call.id").is_null())
        .map(|span| span.name)
        .collect();
    assert_eq!(names, BTreeSet::from(["execute_tool".to_owned()]));
    let sets: BTreeSet<String> =
        meter.of(TOOL_DURATION).iter().map(|each| json!(each.attributes).to_string()).collect();
    assert_eq!(sets.len(), 1);
}
