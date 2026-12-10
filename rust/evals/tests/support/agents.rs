// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The data-driven runner of the evals fixtures' runs (`scripts/conformance/wave2/agents.ts`): an
//! agent on a scripted model, stub tools answering per call id, a fixed clock and sequential ids.

use futures::FutureExt;
use futures::future::{BoxFuture, ready};
use lugos_core::{
    Agent, AgentOptions, BoxError, Budget, Effect, ModelStreamPart, RunOptions, Tool, ToolContext,
    ToolOutput, ToolSpec, define_agent, tool_content,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::Value;
use std::sync::Arc;

/// A stub tool of a run setup: each call id gives a value, or tool content (`content` and
/// `output`, the media fixtures' vocabulary).
struct StubTool {
    spec: ToolSpec,
    effect: Effect,
    calls: Value,
}

impl Tool for StubTool {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn execute(
        &self,
        _input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let call = &self.calls[&ctx.call_id];
        let outcome = match (call.get("value"), call.get("content")) {
            (Some(value), _) => Ok(ToolOutput::Value(value.clone())),
            (None, Some(content)) => serde_json::from_value(content.clone())
                .map(|content| tool_content(content, call["output"].clone()))
                .map_err(Into::into),
            (None, None) => Err(format!("no outcome for call {}", ctx.call_id).into()),
        };
        ready(outcome).boxed()
    }
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a whole number")
}

/// The agent of a run setup.
pub fn agent_of(setup: &Value) -> Agent {
    let turns: Vec<Vec<ModelStreamPart>> =
        serde_json::from_value(setup["model"]["turns"].clone()).expect("the model's turns");
    let model_id = setup["model"]["id"].as_str().expect("the model's id");
    let tools = setup["tools"].as_array().expect("the tools").iter().map(|tool| {
        let stub = StubTool {
            spec: ToolSpec {
                name: tool["name"].as_str().expect("a name").to_owned(),
                description: tool["description"].as_str().expect("a description").to_owned(),
                input_schema: tool["inputSchema"].as_object().cloned().expect("a schema"),
            },
            effect: serde_json::from_value(tool["effect"].clone()).expect("an effect"),
            calls: tool["calls"].clone(),
        };
        Arc::new(stub) as Arc<dyn Tool>
    });
    let mut options = AgentOptions::default();
    options.name = setup["agent"]["name"].as_str().expect("the agent's name").to_owned();
    options.instructions = setup["agent"]["instructions"].as_str().map(str::to_owned);
    options.tools = tools.collect();
    options.clock = Some(Arc::new(fixed_clock(
        number(&setup["clock"]["start"]),
        number(&setup["clock"]["step"]),
    )));
    options.ids =
        Some(Arc::new(sequential_ids(setup["ids"]["prefix"].as_str().expect("the ids' prefix"))));
    let budget: Budget = Budget::new(number(&setup["agent"]["budget"]["maxSteps"]));
    define_agent(Arc::new(fake_model(turns).with_id(model_id)), budget, options)
        .expect("a valid agent")
}

/// The run of a run setup, as `run_golden_set` reads it.
pub fn run_of(setup: &Value) -> lugos_evals::RunEvents {
    use futures::StreamExt;
    let input = setup["input"].as_str().expect("the input").to_owned();
    agent_of(setup).run(input, RunOptions::default()).expect("the run starts").boxed()
}
