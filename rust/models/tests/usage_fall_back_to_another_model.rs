// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/usage/fall-back-to-another-model.test.ts
//!
//! Task: keep answering when your model provider is overloaded, by falling back to another
//! model. A Rust model stream reports a provider failure as an `error` part; `retryable` in its
//! error says a later attempt may succeed.

use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, ErrorCode, ModelPort, ModelStreamPart, RunOptions, Usage,
    define_agent,
};
use lugos_models::{
    FallbackModel, FallbackOptions, OnFallBackFn, ShouldFallBackFn, fallback_model,
};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// A failure as a provider adapter reports it: `retryable` says a later attempt may succeed.
fn provider_failure(message: &str, retryable: bool) -> ModelStreamPart {
    let error = json!({ "name": "Error", "message": message, "retryable": retryable });
    serde_json::from_value(json!({ "type": "error", "error": error })).expect("a part")
}

fn answer() -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": "Your order has shipped." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 40, "outputTokens": 6 } },
    ]))
    .expect("parts")
}

fn support_agent(model: FallbackModel, max_steps: u64) -> lugos_core::Agent {
    let mut options: AgentOptions = AgentOptions::default();
    options.name = "support".to_owned();
    define_agent(Arc::new(model), Budget::new(max_steps), options).expect("a valid agent")
}

/// given a primary model that answers overloaded before its first part, when an agent runs on
/// fallbackModel([primary, backup]), then the backup answers, onFallBack names the primary, and the
/// run still reports the primary id
#[test]
fn the_backup_answers_when_the_primary_is_overloaded() {
    let primary = Arc::new(
        fake_model(vec![vec![provider_failure("overloaded", true)]]).with_id("main:large"),
    );
    let backup = Arc::new(fake_model(vec![answer()]).with_id("backup:small"));
    let switches = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = switches.clone();
    let on_fall_back: OnFallBackFn = Arc::new(move |error: &Value, failed: &dyn ModelPort| {
        seen.lock().expect("unpoisoned").push(format!(
            "{}: {}",
            failed.id(),
            error["message"].as_str().unwrap_or_default()
        ));
    });
    let mut options = FallbackOptions::default();
    options.on_fall_back = Some(on_fall_back);
    let model = fallback_model(vec![primary, backup], options).expect("at least one port");
    // The id is the first port's, so traces and per-run checks stay stable; on_fall_back is how
    // the application learns which model answered.
    assert_eq!(model.id(), "main:large");
    let agent = support_agent(model, 2);

    let mut handle =
        agent.run("Where is my order?", RunOptions::default()).expect("the run starts");
    let mut started = Vec::new();
    let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(&mut handle));
    for event in &events {
        if let AgentEvent::RunStarted { model, .. } = event {
            started.push(model.clone());
        }
    }
    let result = lugos_core::RunResult::from_events(&events);

    assert_eq!(result.output, Some(json!("Your order has shipped.")));
    assert_eq!(*switches.lock().expect("unpoisoned"), ["main:large: overloaded"]);
    assert_eq!(started, [Some("main:large".to_owned())]);
    // The failed attempt reported no usage: the run is charged for the backup's reply only.
    let mut usage = Usage::default();
    (usage.input_tokens, usage.output_tokens) = (40, 6);
    assert_eq!(result.usage, usage);
}

/// given a permanent failure (retryable: false, such as invalid credentials), when the agent
/// runs, then it does not fall back by default and the run ends with the error; a shouldFallBack
/// of your own can choose otherwise
#[test]
fn a_permanent_failure_falls_back_only_by_your_choice() {
    let ports = || -> Vec<Arc<dyn ModelPort>> {
        vec![
            Arc::new(
                fake_model(vec![vec![provider_failure("unauthorized", false)]])
                    .with_id("main:large"),
            ),
            Arc::new(fake_model(vec![answer()]).with_id("backup:small")),
        ]
    };
    let by_default =
        fallback_model(ports(), FallbackOptions::default()).expect("at least one port");
    let failed = block_on(
        support_agent(by_default, 1)
            .run("Where is my order?", RunOptions::default())
            .expect("the run starts")
            .result(),
    );
    assert_eq!(failed.output, None);
    assert_eq!(failed.error.map(|error| error.message), Some("unauthorized".to_owned()));

    let always: ShouldFallBackFn = Arc::new(|_: &Value| true);
    let mut options = FallbackOptions::default();
    options.should_fall_back = Some(always);
    let any_failure = fallback_model(ports(), options).expect("at least one port");
    let answered = block_on(
        support_agent(any_failure, 1)
            .run("Where is my order?", RunOptions::default())
            .expect("the run starts")
            .result(),
    );
    assert_eq!(answered.output, Some(json!("Your order has shipped.")));
}

/// given no port, when fallbackModel is built, then it throws LugosConfigError; its options are
/// typed
#[test]
fn no_port_is_a_config_error() {
    let error = fallback_model(vec![], FallbackOptions::default()).err().expect("an error");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    // The options' functions have these types, and the model is a ModelPort.
    let _should: Option<ShouldFallBackFn> = FallbackOptions::default().should_fall_back;
    let _on: Option<OnFallBackFn> = FallbackOptions::default().on_fall_back;
    fn is_port<P: ModelPort>(_: &P) {}
    let one: Vec<Arc<dyn ModelPort>> = vec![Arc::new(fake_model(vec![]))];
    is_port(&fallback_model(one, FallbackOptions::default()).expect("one port"));
}
