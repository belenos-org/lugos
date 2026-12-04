// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/configuration.test.ts
//!
//! Agent configuration. Token limits are `u64`, so a negative or fractional limit does not
//! compile; the step limit and `max_parallel_tools` are checked. lugos-core has no global state,
//! timer or network access to observe: `define_agent` only builds a value.

mod support;

use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    AgentOptions, Budget, Effect, ErrorCode, ModelPort, ModelRequest, ModelStreamPart, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use support::returning;

struct Silent;

impl ModelPort for Silent {
    fn id(&self) -> &str {
        "test:model"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        stream::empty().boxed()
    }
}

/// FR-C4: given limits that are not a positive integer number of steps or non-negative integer
/// token counts, when defineAgent is called, then it throws LugosConfigError, and importing the
/// package and defining an agent add no globalThis key, start no timer and call no fetch
#[test]
fn invalid_limits_are_refused() {
    let model: Arc<dyn ModelPort> = Arc::new(Silent);
    let refused = define_agent(Arc::clone(&model), Budget::new(0), AgentOptions::<()>::default())
        .err()
        .expect("maxSteps 0 is refused");
    assert_eq!((refused.code, refused.name()), (ErrorCode::ConfigInvalid, "LugosConfigError"));
    assert_eq!(refused.message, "maxSteps must be a positive integer, not 0");
    let mut options = AgentOptions::<()>::default();
    options.max_parallel_tools = 0;
    let refused = define_agent(Arc::clone(&model), Budget::new(1), options).err().expect("refused");
    assert_eq!(refused.message, "maxParallelTools must be a positive integer, not 0");

    let mut budget = Budget::new(1);
    budget.max_output_tokens = Some(100);
    let mut options = AgentOptions::<()>::default();
    options.name = "a".to_owned();
    let agent = define_agent(model, budget, options).expect("a valid agent");
    assert_eq!(agent.name(), "a");
}

/// FR-MD2: given defineAgent with two tools named publish, and with distinct names, when the agents
/// are defined, then the first throws LugosConfigError naming publish and the second is defined
#[test]
fn tool_names_are_distinct() {
    let tool = |name: &str| {
        let mut tool = returning::<()>(name, json!(name));
        tool.effect = Effect::External;
        tool.arc()
    };
    let model: Arc<dyn ModelPort> = Arc::new(Silent);
    let mut twice = AgentOptions::default();
    twice.name = "a".to_owned();
    twice.tools = vec![tool("publish"), tool("look"), tool("publish")];
    let refused = define_agent(Arc::clone(&model), Budget::new(1), twice).err().expect("refused");
    assert_eq!((refused.code, refused.name()), (ErrorCode::ConfigInvalid, "LugosConfigError"));
    assert!(refused.message.contains("publish"), "{}", refused.message);

    let mut distinct = AgentOptions::default();
    distinct.name = "a".to_owned();
    distinct.tools = vec![tool("publish"), tool("look")];
    assert_eq!(define_agent(model, Budget::new(1), distinct).expect("a valid agent").name(), "a");
}
