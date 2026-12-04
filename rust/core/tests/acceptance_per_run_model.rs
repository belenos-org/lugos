// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/per-run-model.test.ts
//!
//! `RunOptions::model` (ADR 0005, section 2): a per-run model, for example one holding a personal
//! key.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::BoxStream;
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, Budget, Effect, ModelPort, ModelRequest,
    ModelStreamPart, RunHandle, RunOptions, SerializedRunState, define_agent,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, returning, settings, text, tool_turn};

/// A scripted model whose id is `a:m`.
struct Named(ScriptedModel);

impl ModelPort for Named {
    fn id(&self) -> &str {
        "a:m"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.0.stream(request)
    }
}

fn model(turns: Vec<Vec<ModelStreamPart>>) -> Arc<dyn ModelPort> {
    Arc::new(Named(ScriptedModel::new(turns)))
}

fn started(run: RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-MD1: given an agent whose model id is a:m, a run with a per-run model of the same id, and a
/// resume, when they run, then each run.started carries model: 'a:m'
#[test]
fn each_run_started_carries_the_model_id() {
    let mut send = returning::<()>("send", json!("sent"));
    send.spec.description = "Sends.".to_owned();
    send.effect = Effect::External;
    send.needs_approval = true;
    let mut options = settings::<()>("a");
    options.tools = vec![send.arc()];
    let agent = define_agent(model(vec![text(&["agent"])]), Budget::new(3), options)
        .expect("a valid agent");

    let own = started(agent.run("Hi", RunOptions::default()).expect("the run starts"));
    let mut per_run = RunOptions::default();
    per_run.model = Some(model(vec![tool_turn(&[("c1", "send", "{}")])]));
    let per_run = started(agent.run("Send.", per_run).expect("the run starts"));
    let Some(AgentEvent::Interrupt { request, state }) =
        per_run.iter().find(|event| matches!(event, AgentEvent::Interrupt { .. }))
    else {
        panic!("not interrupted")
    };
    let state: SerializedRunState =
        serde_json::from_value(json!(state)).expect("the state round-trips");
    let approvals: Approvals =
        [(request.request_id.clone(), ApprovalAnswer::Approved { input: None, content: None })]
            .into();
    let mut resumed = RunOptions::default();
    resumed.model = Some(model(vec![text(&["sent"])]));
    let resumed = started(agent.resume(&state, approvals, resumed).expect("the run resumes"));
    for events in [&own, &per_run, &resumed] {
        assert!(
            matches!(&events[0], AgentEvent::RunStarted { model, .. } if model.as_deref() == Some("a:m")),
            "{:?}",
            events[0]
        );
    }

    // The three runs' events and the last result are the code fixture's (FR-LANG21).
    let mut lines: Vec<Value> =
        own.iter().chain(&per_run).chain(&resumed).map(|event| json!(event)).collect();
    lines.push(json!({ "result": lugos_core::RunResult::from_events(&resumed) }));
    assert_eq!(lines, fixture("per-run-model/per-run-and-resume.jsonl"));
}
