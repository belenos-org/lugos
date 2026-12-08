// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/context/compaction.json` and `redaction.json`, replayed (FR-PRT5; ADR
//! 0021, section 3): each case's `setup` is run with this core, the middleware under test being
//! the only `prepare_model` hook, and each model call's request before and after the hook is
//! compared with the fixture's `JSON.stringify` text, byte for byte. The memo key is this crate's
//! SHA-256 of the head's text. In a case marked `d9`, a caller JSON object's keys are not sorted:
//! a `serde_json::Value` keeps them sorted (divergence D-9), so its texts are compared as parsed
//! JSON, tool call inputs included, and its memo keys, the digest of a text in another key order,
//! are not compared with the fixture's: each is present exactly when the fixture's is, and two
//! model calls share one exactly when the fixture's and the heads this crate recorded do. No
//! SHA-256 is public to these tests, so a memo key is not recomputed from its head.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_context::{
    CompactionMemo, CompactionOptions, RedactWhere, Summary, compaction, redaction,
};
use lugos_core::{BoxError, Middleware, PreparedRequest, RunOptions, StopReason};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{fixture, replayed, run};

/// What a recorded model call held, as the fixture writes it.
type Recorded = Arc<Mutex<Vec<Value>>>;

/// `middleware`'s hook wrapped so that each model call records `before`, the fields `extra`
/// gives once the hook has run, and `after`.
fn recording(
    middleware: Middleware,
    calls: Recorded,
    extra: Arc<dyn Fn() -> Value + Send + Sync>,
) -> Middleware {
    let hook = middleware.prepare_model.expect("a prepare_model hook");
    let mut recorder = Middleware::default();
    recorder.prepare_model = Some(Arc::new(move |ctx, request: PreparedRequest| {
        let before = serde_json::to_string(&request).expect("JSON");
        let (prepared, calls, extra) = (hook(ctx, request), calls.clone(), extra.clone());
        async move {
            let after = prepared.await?;
            let mut call = json!({ "before": before });
            let fields = call.as_object_mut().expect("an object");
            fields.extend(extra().as_object().cloned().unwrap_or_default());
            fields.insert("after".to_owned(), json!(serde_json::to_string(&after).expect("JSON")));
            calls.lock().expect("unpoisoned").push(call);
            Ok(after)
        }
        .boxed()
    }));
    recorder
}

/// A JSON text parsed, with each tool call's input parsed too, so that key order does not count.
fn parsed(text: &str) -> Value {
    fn inputs(value: &mut Value) {
        match value {
            Value::Object(entries) => {
                if entries.get("type") == Some(&json!("tool-call")) {
                    let input = entries["input"].as_str().unwrap_or("");
                    entries["input"] = serde_json::from_str(input).unwrap_or(json!(input));
                }
                entries.values_mut().for_each(inputs);
            }
            Value::Array(items) => items.iter_mut().for_each(inputs),
            _ => {}
        }
    }
    let mut value = serde_json::from_str(text).expect("JSON text");
    inputs(&mut value);
    value
}

/// Compares a recorded call with the fixture's: texts byte for byte, or parsed under D-9.
fn compare(name: &str, d9: bool, recorded: &[Value], expected: &[Value], texts: &[&str]) {
    assert_eq!(recorded.len(), expected.len(), "{name}: model calls");
    for (index, (got, want)) in recorded.iter().zip(expected).enumerate() {
        for (field, value) in want.as_object().expect("a call") {
            let at = format!("{name}, call {}: {field}", index + 1);
            if d9 && texts.contains(&field.as_str()) && value.is_string() {
                let parse = |value: &Value| parsed(value.as_str().unwrap_or(""));
                assert_eq!(parse(&got[field]), parse(value), "{at} (D-9)");
            } else if !(d9 && field == "memoKey") {
                assert_eq!(&got[field], value, "{at}");
            }
        }
    }
}

/// Checks the memo keys of a case, the one marked d9 included, whose keys are not the fixture's
/// (D-9): a model call has a key exactly when the fixture's has one; each key is a lowercase hex
/// SHA-256; and two model calls share a key exactly when the fixture's share one, and exactly when
/// the heads this crate recorded for them are the same text.
fn memo_keys(name: &str, recorded: &[Value], expected: &[Value]) {
    let keys: Vec<(&Value, &Value, &Value)> = recorded
        .iter()
        .zip(expected)
        .map(|(got, want)| (&got["memoKey"], &want["memoKey"], &got["head"]))
        .collect();
    for (index, (got, want, _)) in keys.iter().enumerate() {
        let at = format!("{name}, call {}: memoKey", index + 1);
        assert_eq!(got.is_null(), want.is_null(), "{at}: {got} where the fixture has {want}");
        if let Some(key) = got.as_str() {
            let hex =
                key.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
            assert!(key.len() == 64 && hex, "{at}: {key} is not a lowercase hex SHA-256");
        }
    }
    let keyed: Vec<(usize, &(&Value, &Value, &Value))> =
        keys.iter().enumerate().filter(|(_, (got, _, _))| !got.is_null()).collect();
    for (first, (i, (got_i, want_i, head_i))) in keyed.iter().enumerate() {
        for (j, (got_j, want_j, head_j)) in &keyed[first + 1..] {
            let at = format!("{name}, calls {} and {}: memoKey", i + 1, j + 1);
            assert_eq!(got_i == got_j, want_i == want_j, "{at}: shared as in the fixture");
            assert_eq!(got_i == got_j, head_i == head_j, "{at}: shared as the heads are");
        }
    }
}

/// The memo of a case: a map, and the key, head and whether the summarizer ran for the current
/// model call.
#[derive(Default)]
struct Asked {
    map: HashMap<String, String>,
    heads: HashMap<String, String>,
    key: Option<String>,
    head: Option<String>,
    summarized: bool,
    request_bytes: u64,
}

struct Memo(Arc<Mutex<Asked>>);

impl CompactionMemo for Memo {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        let mut asked = self.0.lock().expect("unpoisoned");
        asked.key = Some(key.to_owned());
        asked.head = asked.heads.get(key).cloned();
        future::ready(Ok(asked.map.get(key).cloned())).boxed()
    }

    fn set<'a>(&'a self, key: &'a str, text: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.0.lock().expect("unpoisoned").map.insert(key.to_owned(), text.to_owned());
        future::ready(Ok(())).boxed()
    }
}

/// FR-PRT5: given the compaction fixture's scripted runs, when each is replayed with this core
/// and compaction, then each model call's request before and after the hook, its byte length,
/// the memo key, the head it hashes and whether the summarizer ran equal the fixture's byte for
/// byte, and the case marked d9 equals it as parsed JSON (D-9)
#[test]
fn compaction_replays_the_fixture() {
    let file = fixture("compaction");
    for case in file["cases"].as_array().expect("cases") {
        let (name, d9) = (case["name"].as_str().unwrap_or(""), case["d9"] == json!(true));
        let options = &case["options"];
        let namespace = options["namespace"].as_str().map(str::to_owned);
        let summary = options["summary"].as_str().unwrap_or("").to_owned();
        let threshold = options["requestBytesAtLeast"].as_u64().expect("a threshold");
        let asked = Arc::new(Mutex::new(Asked::default()));
        let (seen, summarized) = (asked.clone(), asked.clone());
        let named = namespace.clone();
        let mut compacting = CompactionOptions::new(
            move |view: &lugos_context::TriggerView<'_>| {
                seen.lock().expect("unpoisoned").request_bytes = view.request_bytes;
                view.request_bytes >= threshold
            },
            move |head, _| {
                let mut asked = summarized.lock().expect("unpoisoned");
                let text = serde_json::to_string(&(&named, &head)).expect("JSON");
                let key = asked.key.clone().unwrap_or_default();
                asked.heads.insert(key, text.clone());
                (asked.head, asked.summarized) = (Some(text), true);
                let summary = Summary::new(format!("{summary} ({} messages)", head.len()));
                future::ready(Ok(summary)).boxed()
            },
            options["keepSteps"].as_u64().expect("keepSteps"),
            options["chunkSteps"].as_u64().expect("chunkSteps"),
            Arc::new(Memo(asked.clone())),
        );
        compacting.namespace = namespace;
        let calls = Recorded::default();
        let extra = move || {
            let mut asked = asked.lock().expect("unpoisoned");
            let call = json!({
                "requestBytes": asked.request_bytes,
                "memoKey": asked.key, "head": asked.head, "summarized": asked.summarized,
            });
            (asked.key, asked.head, asked.summarized) = (None, None, false);
            call
        };
        let middleware = compaction(compacting).expect("valid options");
        let recorder = recording(middleware, calls.clone(), Arc::new(extra));
        let (agent, _) = replayed(&case["setup"], vec![recorder]);
        let input = case["setup"]["input"].as_str().unwrap_or("");
        let (_, result) = run(&agent, input, RunOptions::default());
        assert_eq!(result.stop_reason, Some(StopReason::End), "{name}");
        let recorded = calls.lock().expect("unpoisoned").clone();
        let expected = case["calls"].as_array().expect("calls");
        memo_keys(name, &recorded, expected);
        compare(name, d9, &recorded, expected, &["before", "after", "head"]);
    }
}

/// FR-PRT5: given the redaction fixture's scripted runs and a redact that replaces each marker
/// with [where], when each is replayed with this core and redaction, then each model call's
/// request before and after the hook equals the fixture's byte for byte, and the case marked d9
/// equals it as parsed JSON (D-9)
#[test]
fn redaction_replays_the_fixture() {
    let file = fixture("redaction");
    for case in file["cases"].as_array().expect("cases") {
        let (name, d9) = (case["name"].as_str().unwrap_or(""), case["d9"] == json!(true));
        let markers: Vec<String> =
            serde_json::from_value(case["markers"].clone()).expect("markers");
        let redact = move |text: &str, place: RedactWhere| {
            let mark = format!("[{}]", place.as_str());
            markers.iter().fold(text.to_owned(), |text, marker| text.replace(marker, &mark))
        };
        let calls = Recorded::default();
        let recorder =
            recording(redaction(Arc::new(redact)), calls.clone(), Arc::new(|| json!({})));
        let (agent, _) = replayed(&case["setup"], vec![recorder]);
        let input = case["setup"]["input"].as_str().unwrap_or("");
        let (_, result) = run(&agent, input, RunOptions::default());
        assert_eq!(result.stop_reason, Some(StopReason::End), "{name}");
        let recorded = calls.lock().expect("unpoisoned").clone();
        let expected = case["calls"].as_array().expect("calls");
        compare(name, d9, &recorded, expected, &["before", "after"]);
    }
}
