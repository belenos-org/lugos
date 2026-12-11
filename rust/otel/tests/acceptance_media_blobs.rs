// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port `packages/otel/test/acceptance/media.test.ts` at M21's pin move (ADR 0026 §7).
//!
//! OpenTelemetry never records media (ADR 0025 §7, ADR 0026 §5). With content `Span`, a media
//! part of the run's input is recorded as `{ type: 'blob', modality, mime_type }` without its
//! content, tool content as its `output` only, and the caller's `redact` sees text only.

mod support;

use lugos_core::{RunInput, UserPart, tool_content};
use lugos_otel::{Content, RedactWhere, TraceOptions, traced_agent};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Recorded, RecordingTracer, agent_with, collect, reply, with};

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
