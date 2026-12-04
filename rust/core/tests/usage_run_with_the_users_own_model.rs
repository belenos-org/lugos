// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/run-with-the-users-own-model.test.ts
//!
//! Task: run an agent with a model built for one user, for example with that user's own API key,
//! so that the credential stays in the caller's closure: `RunOptions::model` replaces the agent's
//! model for one run, and must have the same id so that policies keyed by model id still apply.

mod support;

use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt, future};
use lugos_core::{
    AgentEvent, AgentOptions, ApprovalAnswer, Approvals, Budget, Effect, ErrorCode, FinishReason,
    ModelPort, ModelRequest, ModelStreamPart, ReportedUsage, RunOptions, ToolCall, ToolOutput,
    UnifiedFinishReason, define_agent,
};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{text, tool};

/// A model adapter as an application builds one: the key is read from a callback at each model
/// call.
struct KeyedModel {
    id: String,
    api_key: Box<dyn Fn() -> String + Send + Sync>,
    used: Arc<Mutex<Vec<String>>>,
    turns: Vec<Vec<ModelStreamPart>>,
    calls: AtomicUsize,
}

fn keyed_model(
    id: &str,
    api_key: &'static str,
    used: &Arc<Mutex<Vec<String>>>,
    turns: Vec<Vec<ModelStreamPart>>,
) -> Arc<KeyedModel> {
    Arc::new(KeyedModel {
        id: id.to_owned(),
        api_key: Box::new(move || api_key.to_owned()),
        used: Arc::clone(used),
        turns,
        calls: AtomicUsize::new(0),
    })
}

impl ModelPort for KeyedModel {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.used.lock().expect("unpoisoned").push((self.api_key)());
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let turn = self.turns.get(call).cloned().unwrap_or_else(|| {
            let message = format!("no scripted turn for model call {}", call + 1);
            vec![ModelStreamPart::Error {
                error: json!({ "name": "Error", "message": message }),
                request_sent: None,
            }]
        });
        stream::iter(turn).boxed()
    }
}

fn with_model(model: Arc<KeyedModel>) -> RunOptions {
    let mut options = RunOptions::default();
    options.model = Some(model);
    options
}

/// given an agent and a per-run model of the same id, when a user runs it, then the run uses the
/// per-run model, run.started names the model id and no event or state holds the key; a resumed
/// run uses the agent model unless the per-run model is given again; and a per-run model with
/// another id throws LugosConfigError
#[test]
fn a_per_run_model_of_the_same_id() {
    // A run with the user's model, then a run interrupted and resumed.
    {
        let used = Arc::new(Mutex::new(Vec::new()));
        let mut approve =
            tool("approve", |_, _| future::ready(Ok(ToolOutput::Value(json!("ok")))).boxed());
        approve.spec.description = "Needs a human.".to_owned();
        (approve.effect, approve.needs_approval) = (Effect::Write, true);
        let call_approve = vec![
            ModelStreamPart::ToolCall(ToolCall {
                call_id: "c1".to_owned(),
                name: "approve".to_owned(),
                input: "{}".to_owned(),
            }),
            ModelStreamPart::Finish {
                finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
                usage: Some(ReportedUsage {
                    input_tokens: Some(1),
                    output_tokens: Some(1),
                    ..ReportedUsage::default()
                }),
            },
        ];
        let shared = keyed_model(
            "acme:large",
            "shared-key",
            &used,
            vec![text(&["Resumed on the shared model."])],
        );
        let mut options = AgentOptions::default();
        options.name = "assistant".to_owned();
        options.tools = vec![approve.arc()];
        let agent = define_agent(shared, Budget::new(3), options).expect("a valid agent");
        let users = keyed_model(
            "acme:large",
            "user-7-key",
            &used,
            vec![text(&["From your model."]), call_approve, text(&["Resumed on your model."])],
        );

        // A run with the user's model.
        let mut run = agent.run("Hi", with_model(users.clone())).expect("the run starts");
        let events: Vec<AgentEvent> = block_on((&mut run).collect());
        assert_eq!(*used.lock().expect("unpoisoned"), ["user-7-key"]);
        assert!(matches!(
            &events[0],
            AgentEvent::RunStarted { model: Some(model), .. } if model == "acme:large"
        ));
        assert_eq!(block_on(run.result()).output, Some(json!("From your model.")));
        assert!(!serde_json::to_string(&events).expect("JSON").contains("user-7-key"));

        // A run interrupted for approval: its state holds no key, and the model is not kept in it.
        let paused =
            block_on(agent.run("Do it.", with_model(users.clone())).expect("starts").result());
        let state = paused.state.expect("an interrupted run carries its state");
        assert!(!serde_json::to_string(&state).expect("JSON").contains("user-7-key"));
        let approved = ApprovalAnswer::Approved { input: None, content: None };
        let approvals = Approvals::from([(state.approvals[0].request_id.clone(), approved)]);

        // Resumed without model: the agent's model answers.
        let resumed: Vec<AgentEvent> = block_on(
            agent
                .resume(&state, approvals.clone(), RunOptions::default())
                .expect("resumes")
                .collect(),
        );
        assert!(matches!(
            &resumed[0],
            AgentEvent::RunStarted { model: Some(model), .. } if model == "acme:large"
        ));
        // Resumed with the user's model again: that model answers.
        let again =
            block_on(agent.resume(&state, approvals, with_model(users)).expect("resumes").result());
        assert_eq!(again.output, Some(json!("Resumed on your model.")));
        assert_eq!(
            *used.lock().expect("unpoisoned"),
            ["user-7-key", "user-7-key", "shared-key", "user-7-key"]
        );
    }
    // A per-run model with another id is refused: a run cannot switch models behind a policy
    // keyed by model id.
    {
        let used = Arc::new(Mutex::new(Vec::new()));
        let mut options = AgentOptions::<()>::default();
        options.name = "assistant".to_owned();
        let agent = define_agent(
            keyed_model("acme:large", "k", &used, Vec::new()),
            Budget::new(1),
            options,
        )
        .expect("a valid agent");
        let other = keyed_model("acme:small", "k", &used, Vec::new());

        let refused = agent.run("Hi", with_model(other)).err().expect("refused");
        assert_eq!(refused.code, ErrorCode::ConfigInvalid);
        assert_eq!(refused.message, "a per-run model must have the id acme:large, not acme:small");
        assert!(used.lock().expect("unpoisoned").is_empty());
    }
}
