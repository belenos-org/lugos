// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The order of `run`'s and `resume`'s checks: as in the reference's `agent.run`, the per-run
//! model's id is checked before anything else, so that an input with two faults gets the
//! reference's error (M21 T16, finding F3).

mod support;

use futures::StreamExt;
use futures::stream::{self, BoxStream};
use lugos_core::{
    Approvals, Budget, ErrorCode, ModelPort, ModelRequest, ModelStreamPart, RunOptions,
    SerializedRunState, UserPart, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, settings};

const REFUSED: &str = "a per-run model must have the id test:scripted, not test:other";

/// A model of another id than the agent's.
struct Other;

impl ModelPort for Other {
    fn id(&self) -> &str {
        "test:other"
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        stream::empty().boxed()
    }
}

fn other_model() -> RunOptions<()> {
    let mut options = RunOptions::default();
    options.model = Some(Arc::new(Other));
    options
}

/// A run input with a faulty part and a per-run model of another id is refused for the model,
/// as the reference refuses it.
#[test]
fn a_faulty_input_and_another_model_are_refused_for_the_model() {
    let model = Arc::new(ScriptedModel::new(Vec::new()));
    let agent = define_agent(model.clone(), Budget::new(1), settings::<()>("a")).expect("agent");

    let refused = agent.run(Vec::<UserPart>::new(), other_model()).err().expect("refused");
    assert_eq!(refused.code, ErrorCode::ConfigInvalid);
    assert_eq!(refused.message, REFUSED);
    assert!(model.sent().is_empty());
}

/// A state of another version resumed with a per-run model of another id is refused for the
/// model, as the reference refuses it.
#[test]
fn a_state_of_another_version_and_another_model_are_refused_for_the_model() {
    let model = Arc::new(ScriptedModel::new(Vec::new()));
    let agent = define_agent(model.clone(), Budget::new(1), settings::<()>("a")).expect("agent");
    let state: SerializedRunState = serde_json::from_value(json!({
        "version": 2,
        "runId": "run-1",
        "agent": "a",
        "messages": [],
        "step": 0,
        "usage": { "inputTokens": 0, "outputTokens": 0 },
        "pendingToolCalls": [],
        "toolResults": [],
        "approvals": [],
    }))
    .expect("a state");

    let refused = agent.resume(&state, Approvals::new(), other_model()).err().expect("refused");
    assert_eq!(refused.code, ErrorCode::ConfigInvalid);
    assert_eq!(refused.message, REFUSED);
    assert!(model.sent().is_empty());
}
