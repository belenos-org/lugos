// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts
//!
//! Task: send each model call to the model your own policy chooses, for example a small model
//! for short requests and a large one for long ones.

use futures::executor::block_on;
use lugos_core::{
    AgentOptions, BoxError, Budget, ModelPort, ModelRequest, ModelStreamPart, RunOptions,
    RunResult, define_agent, request_byte_length,
};
use lugos_models::{ChooseFn, RoutedModel, routed_model};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::Arc;

fn reply(text: &str) -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
    .expect("parts")
}

fn run(model: &RoutedModel, input: &str) -> RunResult {
    let mut options: AgentOptions = AgentOptions::default();
    options.name = "support".to_owned();
    let agent =
        define_agent(Arc::new(model.clone()), Budget::new(1), options).expect("a valid agent");
    block_on(agent.run(input, RunOptions::default()).expect("the run starts").result())
}

/// given a choose that picks a model by the size of the request, when two runs ask a short and a
/// long question, then each model call goes to the chosen model and the run reports the router id
#[test]
fn each_model_call_goes_to_the_chosen_model() {
    let small = Arc::new(fake_model(vec![reply("Short answer.")]).with_id("host:small"));
    let large = Arc::new(fake_model(vec![reply("Long answer.")]).with_id("host:large"));
    // The policy is the application's: here, requests above 2,000 bytes go to the large model.
    let (to_small, to_large): (Arc<dyn ModelPort>, Arc<dyn ModelPort>) =
        (small.clone(), large.clone());
    let choose: ChooseFn = Arc::new(move |request: &ModelRequest| {
        Ok(if request_byte_length(request) > 2000 { to_large.clone() } else { to_small.clone() })
    });
    let model = routed_model(move |request: &ModelRequest| choose(request), "router:support");

    let short = run(&model, "Hi");
    let long = run(&model, &format!("Summarise: {}", "lorem ipsum ".repeat(300)));

    assert_eq!(short.output, Some(json!("Short answer.")));
    assert_eq!(long.output, Some(json!("Long answer.")));
    assert_eq!((small.requests().len(), large.requests().len()), (1, 1));
    assert_eq!(model.id(), "router:support");
}

/// given a choose that throws because no model fits, when the agent runs, then no model is called
/// and the run ends with that error
#[test]
fn a_choose_that_fails_ends_the_run_with_its_error() {
    let small = Arc::new(fake_model(vec![reply("Short answer.")]).with_id("host:small"));
    let model = routed_model(
        |_: &ModelRequest| -> Result<Arc<dyn ModelPort>, BoxError> {
            Err("no model for this tenant".into())
        },
        "router:support",
    );
    let result = run(&model, "Hi");
    assert_eq!(result.output, None);
    assert_eq!(
        result.error.map(|error| error.message),
        Some("no model for this tenant".to_owned())
    );
    assert_eq!(small.requests(), []);
}
