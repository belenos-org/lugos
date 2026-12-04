// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The data-driven runner of the event fixtures (ADR 0018, section 4). A fixture with
//! `driver: "data"` describes its whole scenario in `setup`; the runner builds that agent through
//! lugos-core's public API, runs it, and compares each event and the folded result with the
//! fixture's lines in canonical form.

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use lugos_core::{
    AgentEvent, AgentOptions, ModelPort, ModelRequest, ModelStreamPart, define_agent,
};
use lugos_testing::{canonical, sequential_ids};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// The data fixtures this runner reproduces, by path under fixtures/events.
const RUNNABLE: [&str; 1] = ["text-run/streamed-text.jsonl"];
/// The data fixtures that need what a later task builds, with that task.
const PENDING: [(&str, &str); 10] = [
    ("answers-and-tool-errors/denied-with-reason.jsonl", "T15b"),
    ("budgets/usage-summed.jsonl", "T15a"),
    ("cancellation/abort-during-stream.jsonl", "T15a"),
    ("configuration/duplicate-tool-names.jsonl", "T15a"),
    ("incomplete-replies/finish-length.jsonl", "T15a"),
    ("interrupt-resume/approved.jsonl", "T15b"),
    ("long-run/max-steps.jsonl", "T15a"),
    ("provider-data/kept-out-of-events.jsonl", "T15a"),
    ("tool-loop/parallel-ranked.jsonl", "T15a"),
    ("usage-details/cached-input-summed.jsonl", "T15a"),
];

fn events_folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/events")
}

/// The header of a fixture and its other lines, parsed.
fn read_fixture(path: &Path) -> (Value, Vec<Value>) {
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    let mut lines = text
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_str::<Value>(line).expect("each line is JSON"));
    let header = lines.next().expect("the fixture has a header");
    (header, lines.collect())
}

/// Every fixture with `driver: "data"`, by its path under fixtures/events.
fn data_fixtures() -> BTreeMap<String, PathBuf> {
    let mut found = BTreeMap::new();
    for folder in std::fs::read_dir(events_folder()).expect("fixtures/events is readable") {
        let folder = folder.expect("an entry").path();
        for file in std::fs::read_dir(&folder).expect("a fixture folder is readable") {
            let path = file.expect("an entry").path();
            if path
                .extension()
                .is_some_and(|extension| extension == "jsonl")
                && read_fixture(&path).0["driver"] == "data"
            {
                let name = path.strip_prefix(events_folder()).expect("under events");
                found.insert(name.to_string_lossy().replace('\\', "/"), path);
            }
        }
    }
    found
}

/// The scripted model of the data vocabulary: each model call streams the next turn's parts.
struct ScriptedTurns {
    id: String,
    turns: Vec<Vec<ModelStreamPart>>,
    calls: AtomicUsize,
}

impl ScriptedTurns {
    fn new(model: &Value) -> Self {
        let turns = model["turns"]
            .as_array()
            .expect("turns is an array")
            .iter()
            .map(|turn| serde_json::from_value(turn.clone()).expect("a turn is a list of parts"))
            .collect();
        let id = model["id"]
            .as_str()
            .expect("the model has an id")
            .to_owned();
        Self {
            id,
            turns,
            calls: AtomicUsize::new(0),
        }
    }
}

impl ModelPort for ScriptedTurns {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let turn = self
            .turns
            .get(call)
            .cloned()
            .expect("a scripted turn is left");
        stream::iter(turn).boxed()
    }
}

/// Runs a data scenario; returns its events and its result line as JSON values. The vocabulary
/// read so far is the text run's: stub tools, an abort, a resume and budgets past one step come
/// with the runtime that runs them (T15a, T15b). lugos-core takes no clock yet, and no event of a
/// text run carries a time.
fn run_fixture(setup: &Value) -> Vec<Value> {
    for key in ["tools", "abortAfter", "resume"] {
        let unread = setup
            .get(key)
            .is_some_and(|value| !(value.is_null() || value == &json!([]) || value == &json!({})));
        assert!(!unread, "the runner does not read {key} yet");
    }
    let agent_setup = &setup["agent"];
    assert_eq!(
        agent_setup["budget"],
        json!({ "maxSteps": 1 }),
        "the tracer runs one step"
    );
    let mut options = AgentOptions::default();
    options.name = agent_setup["name"].as_str().expect("a name").to_owned();
    options.instructions = agent_setup["instructions"].as_str().map(str::to_owned);
    let prefix = setup["ids"]["prefix"].as_str().expect("an id prefix");
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    let agent = define_agent(Arc::new(ScriptedTurns::new(&setup["model"])), options);

    let mut run = agent.run(setup["input"].as_str().expect("a text input"));
    let events: Vec<AgentEvent> = block_on((&mut run).collect());
    let mut lines: Vec<Value> = events
        .iter()
        .map(|event| serde_json::to_value(event).expect("an event has a JSON form"))
        .collect();
    let result = block_on(run.result());
    lines
        .push(json!({ "result": serde_json::to_value(result).expect("a result has a JSON form") }));
    lines
}

/// FR-LANG21: given every event fixture this runner reproduces so far, when the Rust data-driven
/// runner runs each driver: "data" fixture, then each event and the final result line equal the
/// fixture in canonical form, line by line for exact fixtures
#[test]
fn data_fixtures_reproduce() {
    let fixtures = data_fixtures();
    let listed: BTreeSet<&str> = RUNNABLE
        .iter()
        .copied()
        .chain(PENDING.iter().map(|(name, _)| *name))
        .collect();
    assert_eq!(
        listed,
        fixtures.keys().map(String::as_str).collect::<BTreeSet<_>>()
    );
    for name in RUNNABLE {
        let (header, expected) = read_fixture(&fixtures[name]);
        assert_eq!(header["order"], "exact", "{name}");
        let lines = run_fixture(&header["setup"]);
        assert_eq!(
            lines.iter().map(canonical).collect::<Vec<_>>(),
            expected.iter().map(canonical).collect::<Vec<_>>(),
            "{name}"
        );
    }
}
