// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PMD23 (ADR 0021 §4, ADR 0026 §5): the default cache keys of `cached_model` for requests
//! with media, from `conformance/fixtures/media/cache-keys.json` (the wave-3 rule: the SHA-256 of
//! the JSON text of `[port id, request]`). Each scenario's run is replayed with the Rust core
//! through `cached_model` with the default key and a cache that always misses; each model call's
//! request equals the fixture's as JSON and its key the fixture's byte for byte.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::BoxStream;
use lugos_core::{
    AgentOptions, BoxError, Budget, ModelPort, ModelRequest, ModelStreamPart, RunInput, RunOptions,
    StopReason, Tool, ToolSpec, define_agent,
};
use lugos_models::{CachedModelOptions, ModelCache, cached_model};
use lugos_testing::{canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use support::{StubTool, lock};

/// A cache that always misses and records each key it is asked.
#[derive(Default)]
struct Missing(Mutex<Vec<String>>);

impl ModelCache for Missing {
    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        lock(&self.0).push(key.to_owned());
        futures::future::ready(Ok(None)).boxed()
    }

    fn set<'a>(
        &'a self,
        _: &'a str,
        _: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        futures::future::ready(Ok(())).boxed()
    }
}

/// The port `inner`, recording each request it streams.
struct Recording {
    inner: Arc<dyn ModelPort>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelPort for Recording {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        lock(&self.requests).push(request.clone());
        self.inner.stream(request)
    }
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a whole number")
}

fn tool(tool: &Value) -> Arc<dyn Tool> {
    Arc::new(StubTool {
        spec: ToolSpec {
            name: tool["name"].as_str().expect("a name").to_owned(),
            description: tool["description"].as_str().expect("a description").to_owned(),
            input_schema: tool["inputSchema"].as_object().cloned().expect("a schema"),
        },
        effect: serde_json::from_value(tool["effect"].clone()).expect("an effect"),
        calls: tool["calls"].clone(),
    })
}

/// FR-PMD23: given media/cache-keys.json with requests holding an inline image, a URL part and
/// tool content, when cached_model's default key is computed for each model call, then each key
/// equals the reference's
#[test]
fn each_media_scenario_gives_the_reference_keys() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/fixtures/media/cache-keys.json");
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON");
    let scenarios = fixture["scenarios"].as_array().expect("the scenarios");
    assert_eq!(scenarios.len(), 3);
    for scenario in scenarios {
        let (name, setup) = (scenario["name"].as_str().expect("a name"), &scenario["setup"]);
        assert_eq!(scenario["d9"], Value::Bool(false), "{name}");
        let agent_setup = &setup["agent"];
        let turns: Vec<Vec<ModelStreamPart>> =
            serde_json::from_value(setup["model"]["turns"].clone()).expect("the turns");
        let scripted = fake_model(turns).with_id(setup["model"]["id"].as_str().expect("an id"));
        let recording =
            Arc::new(Recording { inner: Arc::new(scripted), requests: Mutex::default() });
        let cache = Arc::new(Missing::default());
        let model = cached_model(recording.clone(), cache.clone(), CachedModelOptions::default());

        let mut options = AgentOptions::default();
        options.name = agent_setup["name"].as_str().expect("a name").to_owned();
        options.instructions = agent_setup["instructions"].as_str().map(str::to_owned);
        options.tools = agent_setup["tools"].as_array().expect("tools").iter().map(tool).collect();
        let clock = &agent_setup["clock"];
        options.clock =
            Some(Arc::new(fixed_clock(number(&clock["start"]), number(&clock["step"]))));
        let prefix = setup["ids"]["prefix"].as_str().expect("a prefix");
        options.ids = Some(Arc::new(sequential_ids(prefix)));
        let budget = Budget::new(number(&agent_setup["budget"]["maxSteps"]));
        let agent = define_agent(Arc::new(model), budget, options).expect("a valid agent");
        let input: RunInput = serde_json::from_value(setup["input"].clone()).expect("an input");
        let handle = agent.run(input, RunOptions::default()).expect("the run starts");
        let result = futures::executor::block_on(handle.result());
        assert_eq!(result.stop_reason, Some(StopReason::End), "{name}");

        let calls = scenario["calls"].as_array().expect("the calls");
        let (keys, requests) = (lock(&cache.0).clone(), lock(&recording.requests).clone());
        assert_eq!((keys.len(), requests.len()), (calls.len(), calls.len()), "{name}");
        for ((call, key), request) in calls.iter().zip(&keys).zip(&requests) {
            let text = call["request"].as_str().expect("a request text");
            let expected: Value = serde_json::from_str(text).expect("JSON");
            let id = setup["model"]["id"].clone();
            let ours = Value::Array(vec![id, serde_json::to_value(request).expect("JSON")]);
            assert_eq!(canonical(&ours), canonical(&expected), "{name}: the request");
            assert_eq!(key, call["key"].as_str().expect("a key"), "{name}: the key");
        }
    }
}
