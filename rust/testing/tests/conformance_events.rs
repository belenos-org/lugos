// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The data-driven runner of the event fixtures (ADR 0018, section 4). A fixture with
//! `driver: "data"` describes its whole scenario in `setup`; the runner builds that agent through
//! lugos-core's public API, runs it, and compares each event and the folded result with the
//! fixture's lines in canonical form.

use futures::executor::block_on;
use futures::future::{BoxFuture, poll_fn};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, Approvals, BoxError, Budget, Effect, ModelPort,
    ModelRequest, ModelStreamPart, RunHandle, RunOptions, RunResult, SerializableError, StreamText,
    Tool, ToolContext, ToolError, ToolOutput, ToolSpec, define_agent,
};
use lugos_testing::{canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Poll, Waker};

/// The data fixtures this runner reproduces, by path under fixtures/events.
const RUNNABLE: [&str; 11] = [
    "answers-and-tool-errors/denied-with-reason.jsonl",
    "budgets/usage-summed.jsonl",
    "cancellation/abort-during-stream.jsonl",
    "configuration/duplicate-tool-names.jsonl",
    "incomplete-replies/finish-length.jsonl",
    "interrupt-resume/approved.jsonl",
    "long-run/max-steps.jsonl",
    "provider-data/kept-out-of-events.jsonl",
    "text-run/streamed-text.jsonl",
    "tool-loop/parallel-ranked.jsonl",
    "usage-details/cached-input-summed.jsonl",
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
            if path.extension().is_some_and(|extension| extension == "jsonl")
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
        let id = model["id"].as_str().expect("the model has an id").to_owned();
        Self { id, turns, calls: AtomicUsize::new(0) }
    }
}

impl ModelPort for ScriptedTurns {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let turn = self.turns.get(call).cloned().expect("a scripted turn is left");
        stream::iter(turn).boxed()
    }
}

/// The runner's scheduler of completion ranks: a call with rank r settles only after every call
/// of its batch (the tool calls of one model turn) with a lower rank has settled.
#[derive(Default)]
struct Ranks {
    /// For each ranked call id, the call ids of its batch with a lower rank.
    lower: HashMap<String, Vec<String>>,
    settled: Mutex<(HashSet<String>, Vec<Waker>)>,
}

impl Ranks {
    fn new(setup: &Value) -> Self {
        let mut ranks = HashMap::new();
        for tool in setup["tools"].as_array().into_iter().flatten() {
            for (call_id, call) in tool["calls"].as_object().into_iter().flatten() {
                if let Some(rank) = call["rank"].as_u64() {
                    ranks.insert(call_id.clone(), rank);
                }
            }
        }
        let mut lower = HashMap::new();
        for turn in setup["model"]["turns"].as_array().into_iter().flatten() {
            let batch: Vec<&str> = turn
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|part| part["callId"].as_str())
                .collect();
            for id in &batch {
                let Some(rank) = ranks.get(*id) else { continue };
                let before =
                    batch.iter().filter(|other| ranks.get(**other).is_some_and(|r| r < rank));
                lower.insert((*id).to_owned(), before.map(|other| (*other).to_owned()).collect());
            }
        }
        Self { lower, settled: Mutex::default() }
    }

    async fn wait(&self, call_id: &str) {
        let lower = self.lower.get(call_id).cloned().unwrap_or_default();
        poll_fn(|context| {
            let mut settled = self.settled.lock().expect("unpoisoned");
            if lower.iter().all(|id| settled.0.contains(id)) {
                return Poll::Ready(());
            }
            settled.1.push(context.waker().clone());
            Poll::Pending
        })
        .await;
    }

    fn settle(&self, call_id: &str) {
        let mut settled = self.settled.lock().expect("unpoisoned");
        settled.0.insert(call_id.to_owned());
        settled.1.drain(..).for_each(Waker::wake);
    }
}

/// A stub tool of the data vocabulary: it answers each call by tool call id.
struct StubTool {
    stub: Value,
    ranks: Arc<Ranks>,
}

impl Tool for StubTool {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(self.stub.clone()).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        serde_json::from_value(self.stub["effect"].clone()).expect("an effect")
    }

    fn idempotent(&self) -> bool {
        self.stub["idempotent"].as_bool().unwrap_or(false)
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        futures::future::ready(Ok(self.stub["needsApproval"].as_bool().unwrap_or(false))).boxed()
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let call = self.stub["calls"][&ctx.call_id].clone();
        let ranks = Arc::clone(&self.ranks);
        async move {
            ranks.wait(&ctx.call_id).await;
            ranks.settle(&ctx.call_id);
            if let Some(message) = call["throw"].as_str() {
                return Err(message.into());
            }
            if call.get("error").is_some() {
                let code = serde_json::from_value(call["error"]["code"].clone())?;
                let message = call["error"]["message"].as_str().unwrap_or_default();
                return Ok(ToolOutput::Error(ToolError::new(code, message)));
            }
            Ok(ToolOutput::Value(call.get("value").cloned().ok_or("no scripted call")?))
        }
        .boxed()
    }
}

/// Runs a data scenario; returns its events and its result line (or the error that defining the
/// agent raised) as JSON values.
fn run_fixture(setup: &Value) -> Vec<Value> {
    let agent_setup = &setup["agent"];
    let mut budget = Budget::new(agent_setup["budget"]["maxSteps"].as_u64().expect("maxSteps"));
    budget.max_input_tokens = agent_setup["budget"]["maxInputTokens"].as_u64();
    budget.max_output_tokens = agent_setup["budget"]["maxOutputTokens"].as_u64();
    let mut options = AgentOptions::default();
    options.name = agent_setup["name"].as_str().expect("a name").to_owned();
    options.instructions = agent_setup["instructions"].as_str().map(str::to_owned);
    if let Some(most) = agent_setup["maxParallelTools"].as_u64() {
        options.max_parallel_tools = usize::try_from(most).expect("a small number");
    }
    options.tool_choice = agent_setup
        .get("toolChoice")
        .map(|choice| serde_json::from_value(choice.clone()).expect("a tool choice"));
    options.end_on = agent_setup["endOn"].as_str().map(str::to_owned);
    options.stream_text = agent_setup["streamText"].as_str().map(|text| match text {
        "held" => StreamText::Held,
        _ => StreamText::Live,
    });
    let prefix = setup["ids"]["prefix"].as_str().expect("an id prefix");
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    let clock = &setup["clock"];
    let start = clock["start"].as_u64().expect("a start");
    options.clock = Some(Arc::new(fixed_clock(start, clock["step"].as_u64().expect("a step"))));
    let ranks = Arc::new(Ranks::new(setup));
    let tools = setup["tools"].as_array().expect("tools is an array");
    options.tools = tools
        .iter()
        .map(|stub| {
            Arc::new(StubTool { stub: stub.clone(), ranks: Arc::clone(&ranks) }) as Arc<dyn Tool>
        })
        .collect();
    let model = Arc::new(ScriptedTurns::new(&setup["model"]));
    let agent = match define_agent(model, budget, options) {
        Ok(agent) => agent,
        Err(error) => return vec![json!({ "thrown": SerializableError::from(&error) })],
    };

    let controller = AbortController::new();
    let abort_after =
        setup["abortAfter"].as_u64().map(|after| usize::try_from(after).expect("small"));
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let run = agent.run(setup["input"].as_str().expect("a text input"), run_options);
    let mut events: Vec<AgentEvent> = Vec::new();
    let mut result = record(run.expect("the run starts"), &mut events, abort_after, &controller);
    // A resume answers each request of the interrupted run by its tool call id.
    if let (Some(answers), Some(state)) = (setup["resume"].get("answers"), result.state.take()) {
        let approvals: Approvals = state
            .approvals
            .iter()
            .filter_map(|request| {
                let answer = answers.get(&request.call.as_ref()?.call_id)?;
                Some((request.request_id.clone(), serde_json::from_value(answer.clone()).ok()?))
            })
            .collect();
        let mut run_options = RunOptions::default();
        run_options.signal = Some(controller.signal());
        let run = agent.resume(&state, approvals, run_options).expect("the run resumes");
        result = record(run, &mut events, abort_after, &controller);
    }
    let mut lines: Vec<Value> = events
        .iter()
        .map(|event| serde_json::to_value(event).expect("an event has a JSON form"))
        .collect();
    lines
        .push(json!({ "result": serde_json::to_value(result).expect("a result has a JSON form") }));
    lines
}

/// Takes a run's events into `events`, aborting after the `abort_after`th event of all runs, and
/// returns its result.
fn record(
    mut run: RunHandle,
    events: &mut Vec<AgentEvent>,
    abort_after: Option<usize>,
    controller: &AbortController,
) -> RunResult {
    block_on(async {
        while let Some(event) = run.next().await {
            events.push(event);
            if Some(events.len()) == abort_after {
                controller.abort();
            }
        }
    });
    block_on(run.result())
}

/// FR-LANG21: given every event fixture this runner reproduces so far, when the Rust data-driven
/// runner runs each driver: "data" fixture, then each event and the final result line equal the
/// fixture in canonical form, line by line for exact fixtures
#[test]
fn data_fixtures_reproduce() {
    let fixtures = data_fixtures();
    let listed: BTreeSet<&str> = RUNNABLE.iter().copied().collect();
    assert_eq!(listed, fixtures.keys().map(String::as_str).collect::<BTreeSet<_>>());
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
