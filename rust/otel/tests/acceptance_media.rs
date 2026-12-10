// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! OpenTelemetry never records media (ADR 0025 §7, ADR 0026 §5). With content `Span`, a media
//! part of the run's input is recorded as `{ type: 'blob', modality, mime_type }` without its
//! content, tool content as its `output` only, and the caller's `redact` sees text only. The first
//! test ports `packages/otel/test/acceptance/media.test.ts` (M20), under `Ports: none` until the
//! pin moves (ADR 0026 §7); the second replays `conformance/fixtures/media/spans.json` (FR-PMD9).

mod support;

use lugos_core::{RunInput, UserPart, tool_content};
use lugos_otel::{Content, RedactWhere, TraceOptions, traced_agent};
use lugos_testing::{canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Recorded, RecordingTracer, agent_with, collect, reply, turn, with};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PDF_DATA: &str = "JVBERi0xLjQK";
const SIGNED: &str = "https://images.example.test/cat.webp?sig=SIGNED-SECRET";
/// What must never reach a span: the payloads, the URL and its parts.
const FORBIDDEN: [&str; 5] = [PNG_DATA, PDF_DATA, SIGNED, "images.example.test", "SIGNED-SECRET"];

fn input() -> RunInput {
    serde_json::from_value(json!([
        { "type": "text", "text": "Compare ana@example.org with these." },
        { "type": "image", "mediaType": "image/png", "data": PNG_DATA },
        { "type": "image", "mediaType": "image/webp", "url": SIGNED },
        { "type": "file", "mediaType": "application/pdf", "filename": "report.pdf", "data": PDF_DATA },
    ]))
    .expect("a run input")
}

fn png() -> Vec<UserPart> {
    serde_json::from_value(json!([{ "type": "image", "mediaType": "image/png", "data": PNG_DATA }]))
        .expect("parts")
}

type Seen = Arc<Mutex<Vec<(String, RedactWhere)>>>;

/// The run traced with `content` and a recording `redact`: its spans.
fn traced(content: Content, seen: &Seen) -> Vec<Recorded> {
    let snapshot = with::<()>("snapshot", |_| tool_content(png(), json!({ "page": 1 })));
    let call = [("c1", "snapshot", r#"{"page":1}"#)];
    let turns = vec![reply(&[], &call, json!("none")), reply(&["Both match."], &[], json!("none"))];
    let agent =
        agent_with("reader", "prov:mod", turns, 2, |options| options.tools = vec![snapshot]);
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.content = content;
    let seen = Arc::clone(seen);
    options.redact = Some(Arc::new(move |text: &str, place| {
        seen.lock().expect("unpoisoned").push((text.to_owned(), place));
        text.replace("ana@example.org", "[email]")
    }));
    let agent = traced_agent(agent, options);
    collect(agent.run(input(), Default::default()).expect("the run starts"));
    tracer.spans()
}

fn only<'a>(spans: &'a [Recorded], name: &str) -> &'a Recorded {
    let mut named = spans.iter().filter(|span| span.name == name);
    let span = named.next().expect("the span");
    assert!(named.next().is_none(), "one span {name}");
    span
}

/// Every exported attribute of `spans`, as JSON text.
fn exported(spans: &[Recorded]) -> String {
    Value::Array(spans.iter().map(Recorded::json).collect()).to_string()
}

/// FR-MED11: given tracedAgent with content 'span' and a redact, inputs with an inline image, a
/// signed image URL and a PDF, and a tool returning tool content, when the run is traced, then
/// gen_ai.input.messages holds each media part as { type: 'blob', modality, mime_type } without
/// content, modality image or document, no exported attribute or event holds a payload or the
/// URL, redact receives text only, and with content 'none' nothing changes
#[test]
fn media_parts_are_blobs_without_content() {
    let seen: Seen = Arc::default();
    let spans = traced(Content::Span, &seen);
    let run = &only(&spans, "invoke_agent reader").attributes;
    assert_eq!(
        run["gen_ai.input.messages"],
        json!([{
            "role": "user",
            "parts": [
                { "type": "text", "content": "Compare [email] with these." },
                { "type": "blob", "modality": "image", "mime_type": "image/png" },
                { "type": "blob", "modality": "image", "mime_type": "image/webp" },
                { "type": "blob", "modality": "document", "mime_type": "application/pdf" },
            ],
        }])
    );
    // Tool content is recorded as its output only.
    let tool = &only(&spans, "execute_tool snapshot").attributes;
    assert_eq!(tool["gen_ai.tool.call.result"], json!({ "page": 1 }));
    let text = exported(&spans);
    for forbidden in FORBIDDEN {
        assert!(!text.contains(forbidden), "{forbidden}");
    }
    let given = seen.lock().expect("unpoisoned").clone();
    assert!(given.contains(&("Compare ana@example.org with these.".to_owned(), RedactWhere::User)));
    assert!(given.contains(&("Both match.".to_owned(), RedactWhere::Assistant)));
    for (text, _) in &given {
        for forbidden in FORBIDDEN {
            assert!(!text.contains(forbidden), "{forbidden}");
        }
    }

    seen.lock().expect("unpoisoned").clear();
    let none = traced(Content::None, &seen);
    assert_eq!(*seen.lock().expect("unpoisoned"), Vec::new());
    assert!(!only(&none, "invoke_agent reader").attributes.contains_key("gen_ai.input.messages"));
    let tool = &only(&none, "execute_tool snapshot").attributes;
    assert!(!tool.contains_key("gen_ai.tool.call.result"));
    let quiet = exported(&none);
    for forbidden in FORBIDDEN {
        assert!(!quiet.contains(forbidden), "{forbidden}");
    }
}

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
