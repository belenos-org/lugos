// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/usage/replay-a-cached-reply.test.ts
//!
//! Task: answer a repeated question from your own cache instead of paying for another model call.
//! lugos runs no background work: the write of a reply waits for `CachedModel::flush()`, which
//! you drive when you choose (on a task of your executor, or after each run as here).

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{
    AgentOptions, BoxError, Budget, ModelPort, ModelRequest, ModelStreamPart, RunOptions,
    RunResult, Usage, define_agent,
};
use lugos_models::{
    CacheEntryInvalid, CachedModel, CachedModelOptions, ErrorFn, KeyFn, ModelCache, cached_model,
};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

fn answer() -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": "We open at 9." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 40, "outputTokens": 5 } },
    ]))
    .expect("parts")
}

/// Your store: a map here, a key-value service in production, with your own lifetime.
#[derive(Default)]
struct Store(Mutex<HashMap<String, Vec<ModelStreamPart>>>);

impl ModelCache for Store {
    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        future::ready(Ok(self.0.lock().expect("unpoisoned").get(key).cloned())).boxed()
    }

    fn set<'a>(
        &'a self,
        key: &'a str,
        parts: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.0.lock().expect("unpoisoned").insert(key.to_owned(), parts.to_vec());
        future::ready(Ok(())).boxed()
    }
}

fn ask(model: &CachedModel) -> RunResult {
    let mut options: AgentOptions = AgentOptions::default();
    options.name = "faq".to_owned();
    let agent =
        define_agent(Arc::new(model.clone()), Budget::new(1), options).expect("a valid agent");
    block_on(
        agent.run("When do you open?", RunOptions::default()).expect("the run starts").result(),
    )
}

/// given cachedModel over a model and a store of your own, when the same question is asked twice,
/// then the model is called once and the second run replays the reply at zero usage
#[test]
fn the_second_run_replays_the_reply() {
    let provider = Arc::new(fake_model(vec![answer()]).with_id("host:large"));
    let model =
        cached_model(provider.clone(), Arc::new(Store::default()), CachedModelOptions::default());

    let first = ask(&model);
    block_on(model.flush());
    let second = ask(&model);

    assert_eq!(first.output, Some(json!("We open at 9.")));
    assert_eq!(second.output, Some(json!("We open at 9.")));
    assert_eq!(provider.requests().len(), 1);
    let mut usage = Usage::default();
    (usage.input_tokens, usage.output_tokens) = (40, 5);
    assert_eq!(first.usage, usage);
    assert_eq!(second.usage, Usage::default());
    assert_eq!(model.id(), "host:large");
}

/// A store that is down.
struct Down;

impl ModelCache for Down {
    fn get<'a>(
        &'a self,
        _key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        future::ready(Err("store unreachable".into())).boxed()
    }

    fn set<'a>(
        &'a self,
        _key: &'a str,
        _parts: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        future::ready(Err("store unreachable".into())).boxed()
    }
}

/// given a store that is down and a key scoped by tenant, when a question is asked, then the model
/// still answers and onError receives the store failure
#[test]
fn a_store_that_is_down_never_stops_the_answer() {
    let failures = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = failures.clone();
    // Put in the key whatever changes the answer and is not in the request: here, the tenant.
    let key: KeyFn = Arc::new(|request: &ModelRequest| {
        format!("tenant-a:{}", serde_json::to_string(&request.messages).unwrap_or_default())
    });
    let on_error: ErrorFn =
        Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            // A stored entry that is not a complete reply comes as a CacheEntryInvalid.
            let invalid = error.downcast_ref::<CacheEntryInvalid>().is_some();
            seen.lock().expect("unpoisoned").push(format!("{error} (invalid entry: {invalid})"));
        });
    let mut options = CachedModelOptions::default();
    (options.key, options.on_error) = (Some(key), Some(on_error));
    let model = cached_model(
        Arc::new(fake_model(vec![answer()]).with_id("host:large")),
        Arc::new(Down),
        options,
    );

    let result = ask(&model);
    block_on(model.flush());

    assert_eq!(result.output, Some(json!("We open at 9.")));
    assert_eq!(
        *failures.lock().expect("unpoisoned"),
        ["store unreachable (invalid entry: false)", "store unreachable (invalid entry: false)"]
    );
}
