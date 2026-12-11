// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! OpenTelemetry never records media (ADR 0025 §7, ADR 0026 §5): the runs of
//! `conformance/fixtures/media/spans.json`, traced with content `Span` and a recording `redact`,
//! give the reference's spans, each media part a blob without its content, and `redact` sees text
//! only (FR-PMD9). The port of `packages/otel/test/acceptance/media.test.ts` (M20) is
//! `acceptance_media_blobs.rs`.

mod support;

use lugos_core::{RunInput, tool_content};
use lugos_otel::{Content, RedactWhere, TraceOptions, traced_agent};
use lugos_testing::{canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Recorded, RecordingTracer, agent_with, collect, turn, with};

type Seen = Arc<Mutex<Vec<(String, RedactWhere)>>>;

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().expect("a string")
}

/// FR-PMD9: given traced with content span capture and a redact, inputs with an inline image, a
/// signed image URL and a PDF, tool content, and the spans of media/spans.json, when the runs are
/// traced, then the span attributes equal the reference's, each media part a blob without
/// content; no exported attribute contains a payload or the URL; redact receives text only; with
/// capture off nothing changes
#[test]
fn media_spans_equal_the_references() {
    let path =
        format!("{}/../../conformance/fixtures/media/spans.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON");
    let forbidden = fixture["forbidden"].as_array().expect("the forbidden texts");
    for case in fixture["cases"].as_array().expect("cases") {
        let (name, run, trace) = (text(case, "name"), &case["run"], &case["trace"]);
        let clock = |value: &Value| {
            let number = |key: &str| value[key].as_u64().expect("a number");
            fixed_clock(number("start"), number("step"))
        };
        let tools = run["agent"]["tools"].as_array().expect("tools").iter().map(|tool| {
            let calls = tool["calls"].clone();
            with::<()>(text(tool, "name"), move |ctx| {
                let call = &calls[&ctx.call_id];
                let content = serde_json::from_value(call["content"].clone()).expect("parts");
                tool_content(content, call["output"].clone())
            })
        });
        let turns = run["model"]["turns"].as_array().expect("turns").iter().cloned().map(turn);
        let agent = agent_with(
            text(&run["agent"], "name"),
            text(&run["model"], "id"),
            turns.collect(),
            run["agent"]["budget"]["maxSteps"].as_u64().expect("maxSteps"),
            |options| {
                options.instructions = run["agent"]["instructions"].as_str().map(str::to_owned);
                options.tools = tools.collect();
                options.clock = Some(Arc::new(clock(&run["agent"]["clock"])));
                options.ids = Some(Arc::new(sequential_ids(text(&run["ids"], "prefix"))));
            },
        );
        let tracer = RecordingTracer::default();
        let mut options = TraceOptions::new(tracer.clone());
        options.clock = Some(Arc::new(clock(&trace["clock"])));
        if trace["content"] == "span" {
            options.content = Content::Span;
        }
        let seen: Seen = Arc::default();
        let (find, replace) = (text(&trace["redact"], "find"), text(&trace["redact"], "replace"));
        let (find, replace, given) = (find.to_owned(), replace.to_owned(), Arc::clone(&seen));
        options.redact = Some(Arc::new(move |text: &str, place| {
            given.lock().expect("unpoisoned").push((text.to_owned(), place));
            text.replace(&find, &replace)
        }));
        let input: RunInput = serde_json::from_value(run["input"].clone()).expect("a run input");
        collect(traced_agent(agent, options).run(input, Default::default()).expect("a run"));

        let spans = Value::Array(tracer.spans().iter().map(Recorded::json).collect());
        assert_eq!(canonical(&spans), canonical(&case["spans"]), "{name}: spans");
        let redacted: Vec<Value> = seen
            .lock()
            .expect("unpoisoned")
            .iter()
            .map(|(text, place)| {
                let place = match place {
                    RedactWhere::User => "user",
                    RedactWhere::Assistant => "assistant",
                    RedactWhere::ToolArguments => "tool.arguments",
                    _ => "tool.result",
                };
                json!([text, place])
            })
            .collect();
        assert_eq!(Value::Array(redacted.clone()), case["redacted"], "{name}: redacted");
        let exported = format!("{spans}{}", Value::Array(redacted));
        for text in forbidden {
            assert!(!exported.contains(text.as_str().expect("a text")), "{name}: {text}");
        }
    }
}
