// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT6 (M18; ADR 0021, section 3): the default cache keys of `conformance/fixtures/models/
//! cache-keys.json`. Each scenario's run is replayed with the Rust core (its agent, scripted
//! model, stub tools, clock and ids), through `cached_model` with the default key and a cache that
//! always misses; each model call's key must equal the fixture's byte for byte, which, since it is
//! the SHA-256 of the request text, means the text is the reference's too. The scenario marked
//! `d9` holds objects whose keys the reference keeps unsorted: its requests are equal as JSON, and
//! its keys differ (divergence D-37). In every scenario, that one included, two model calls share a
//! key exactly when the fixture's do and when this crate's JSON texts of their model id and request
//! are the same. No SHA-256 is public to these tests, so a key is not recomputed from that text.
//! A setup's `sampling` is what a caller's port wrapping `cached_model` sets on each request the
//! core builds (the core sets no temperature and no seed), and its agent's `output` schema accepts
//! any answer as it is.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::BoxStream;
use lugos_core::{
    AgentOptions, BoxError, Budget, ModelPort, ModelRequest, ModelStreamPart, OutputSchema,
    RunOptions, StopReason, Tool, ToolSpec, define_agent, json_text,
};
use lugos_models::{CachedModelOptions, ModelCache, cached_model};
use lugos_testing::{canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use support::{StubTool, lock};

/// Checks that two model calls of a scenario, the one marked d9 included, share a key exactly
/// when the fixture's share one, and exactly when this crate's JSON texts of their model id and
/// request (`json_text`, the D-37 form) are the same.
fn shared_keys(
    name: &str,
    keys: &[String],
    calls: &[Value],
    id: &Value,
    requests: &[ModelRequest],
) {
    let texts: Vec<String> = requests
        .iter()
        .map(|request| {
            json_text(&Value::Array(vec![id.clone(), serde_json::to_value(request).expect("JSON")]))
        })
        .collect();
    for i in 0..keys.len() {
        for j in i + 1..keys.len() {
            let at = format!("{name}, calls {} and {}", i + 1, j + 1);
            let shared = keys[i] == keys[j];
            assert_eq!(
                shared,
                calls[i]["key"] == calls[j]["key"],
                "{at}: shared as in the fixture"
            );
            assert_eq!(shared, texts[i] == texts[j], "{at}: shared as the request texts are");
        }
    }
}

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

/// The port `inner`, given each request with the setup's temperature and seed.
struct Sampled {
    inner: Arc<dyn ModelPort>,
    temperature: Option<f64>,
    seed: Option<i64>,
}

impl ModelPort for Sampled {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(&self, mut request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        if self.temperature.is_some() {
            request.temperature = self.temperature;
        }
        if self.seed.is_some() {
            request.seed = self.seed;
        }
        self.inner.stream(request)
    }
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a whole number")
}

/// The stub tools of a scenario's agent.
fn tools(setup: &Value) -> Vec<Arc<dyn Tool>> {
    let tools = setup.as_array().expect("the tools");
    tools
        .iter()
        .map(|tool| {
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
        })
        .collect()
}

/// FR-PRT6: given each scenario of the cache-keys fixture, when Rust replays it with its own core
/// through cachedModel with the default key, then each model call's key equals the fixture's byte
/// for byte, and the D-9 scenario's requests equal the fixture's as JSON
#[test]
fn each_scenario_gives_the_reference_keys() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/fixtures/models/cache-keys.json");
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON");
    let scenarios = fixture["scenarios"].as_array().expect("the scenarios");
    assert_eq!(scenarios.len(), 6);
    for scenario in scenarios {
        let (name, setup) = (scenario["name"].as_str().expect("a name"), &scenario["setup"]);
        let agent_setup = &setup["agent"];
        let turns: Vec<Vec<ModelStreamPart>> =
            serde_json::from_value(setup["model"]["turns"].clone()).expect("the turns");
        let scripted = fake_model(turns).with_id(setup["model"]["id"].as_str().expect("an id"));
        let recording =
            Arc::new(Recording { inner: Arc::new(scripted), requests: Mutex::default() });
        let cache = Arc::new(Missing::default());
        let model = cached_model(recording.clone(), cache.clone(), CachedModelOptions::default());
        let sampling = &setup["sampling"];
        let model: Arc<dyn ModelPort> = if sampling.is_null() {
            Arc::new(model)
        } else {
            let (temperature, seed) = (sampling["temperature"].as_f64(), sampling["seed"].as_i64());
            Arc::new(Sampled { inner: Arc::new(model), temperature, seed })
        };

        let mut options = AgentOptions::default();
        options.name = agent_setup["name"].as_str().expect("a name").to_owned();
        options.instructions = agent_setup["instructions"].as_str().map(str::to_owned);
        options.tool_choice = serde_json::from_value(agent_setup["toolChoice"].clone()).ok();
        options.end_on = agent_setup["endOn"].as_str().map(str::to_owned);
        options.output = agent_setup["output"]["schema"]
            .as_object()
            .map(|schema| OutputSchema::new(schema.clone(), Ok));
        options.tools = tools(&agent_setup["tools"]);
        let clock = &agent_setup["clock"];
        options.clock =
            Some(Arc::new(fixed_clock(number(&clock["start"]), number(&clock["step"]))));
        let prefix = setup["ids"]["prefix"].as_str().expect("a prefix");
        options.ids = Some(Arc::new(sequential_ids(prefix)));
        let mut budget = Budget::new(number(&agent_setup["budget"]["maxSteps"]));
        budget.max_output_tokens = agent_setup["budget"]["maxOutputTokens"].as_u64();
        let agent = define_agent(model, budget, options).expect("a valid agent");
        let input = setup["input"].as_str().expect("an input");
        let handle = agent.run(input, RunOptions::default()).expect("the run starts");
        let result = futures::executor::block_on(handle.result());
        assert_eq!(result.stop_reason, Some(StopReason::End), "{name}");

        let calls = scenario["calls"].as_array().expect("the calls");
        let (keys, requests) = (lock(&cache.0).clone(), lock(&recording.requests).clone());
        assert_eq!((keys.len(), requests.len()), (calls.len(), calls.len()), "{name}");
        let d9 = scenario["d9"] == Value::Bool(true);
        shared_keys(name, &keys, calls, &setup["model"]["id"], &requests);
        for ((call, key), request) in calls.iter().zip(&keys).zip(&requests) {
            let text = call["request"].as_str().expect("a request text");
            let expected: Value = serde_json::from_str(text).expect("JSON");
            let id = setup["model"]["id"].clone();
            let ours = Value::Array(vec![id, serde_json::to_value(request).expect("JSON")]);
            assert_eq!(canonical(&ours), canonical(&expected), "{name}: the request");
            if d9 {
                assert_ne!(key, call["key"].as_str().expect("a key"), "{name}: D-9");
                assert!(key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()));
            } else {
                assert_eq!(key, call["key"].as_str().expect("a key"), "{name}: the key");
            }
        }
    }
}
