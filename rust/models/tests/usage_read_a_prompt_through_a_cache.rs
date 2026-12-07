// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/usage/read-a-prompt-through-a-cache.test.ts
//!
//! Task: read your agent's instructions from your prompt registry by name and label, and keep
//! serving them while the registry is slow or down. A stale prompt is served at once; its
//! revalidation waits for `CachedPromptSource::refresh()`, which you drive when you choose.

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{
    AgentOptions, BoxError, Budget, Clock, ErrorCode, LugosError, ModelStreamPart, RunOptions,
    define_agent,
};
use lugos_models::{
    CachedPromptSource, CachedPromptSourceOptions, Prompt, PromptFallbackFn, PromptNotFound,
    PromptRef, PromptSource, cached_prompt_source,
};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// Your registry client: here a map, in production an HTTP client or a database.
#[derive(Default)]
struct Registry {
    prompts: HashMap<String, Prompt>,
    down: AtomicBool,
    calls: AtomicUsize,
}

impl PromptSource for Registry {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let answer = if self.down.load(Ordering::SeqCst) {
            Err("registry unreachable".into())
        } else {
            let at = reference
                .label
                .as_ref()
                .or(reference.version.as_ref())
                .map_or("latest", String::as_str);
            let key = format!("{}#{at}", reference.name);
            match self.prompts.get(&key) {
                Some(prompt) => Ok(Prompt { label: reference.label.clone(), ..prompt.clone() }),
                None => Err(PromptNotFound { message: format!("no prompt {key}") }.into()),
            }
        };
        future::ready(answer).boxed()
    }
}

/// Your clock.
#[derive(Default)]
struct Now(AtomicU64);

impl Clock for Now {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// given cachedPromptSource over your registry, when the agent is built twice from a label and
/// the registry then goes down, then the registry is read once, the version is known, and the
/// stale prompt keeps serving
#[test]
fn the_stale_prompt_keeps_serving() {
    let triage = Prompt {
        name: "triage".to_owned(),
        version: "7".to_owned(),
        text: "Sort the ticket by urgency.".to_owned(),
        label: None,
    };
    let registry = Arc::new(Registry {
        prompts: HashMap::from([("triage#production".to_owned(), triage.clone())]),
        ..Registry::default()
    });
    let now = Arc::new(Now::default());
    let failures = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = failures.clone();
    // A label may move: read it again at most once a minute.
    let mut options = CachedPromptSourceOptions::new(60_000, now.clone());
    options.on_error =
        Some(Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            seen.lock().expect("unpoisoned").push(error.to_string());
        }));
    let prompts: CachedPromptSource = cached_prompt_source(registry.clone(), options);
    let production = PromptRef::name("triage").label("production");

    let prompt = block_on(prompts.get(&production)).expect("a prompt");
    let mut agent_options: AgentOptions = AgentOptions::default();
    agent_options.name = "triage".to_owned();
    agent_options.instructions = Some(prompt.text.clone());
    let reply: Vec<ModelStreamPart> = serde_json::from_value(json!([
        { "type": "text-delta", "delta": "urgent" },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
    .expect("parts");
    let agent = define_agent(Arc::new(fake_model(vec![reply])), Budget::new(1), agent_options)
        .expect("a valid agent");
    let result = block_on(
        agent.run("The site is down.", RunOptions::default()).expect("the run starts").result(),
    );
    assert_eq!(result.output, Some(json!("urgent")));
    assert_eq!(prompt, Prompt { label: Some("production".to_owned()), ..triage });

    block_on(prompts.get(&production)).expect("a prompt");
    assert_eq!(registry.calls.load(Ordering::SeqCst), 1);

    registry.down.store(true, Ordering::SeqCst);
    now.0.store(120_000, Ordering::SeqCst);
    let stale = block_on(prompts.get(&production)).expect("a prompt");
    block_on(prompts.refresh()); // the revalidation runs when you drive it
    assert_eq!(stale.version, "7");
    assert_eq!(*failures.lock().expect("unpoisoned"), ["registry unreachable"]);
}

/// given a bundled fallback, when the registry is down on the first read, then the bundled prompt
/// answers with its own version, and a missing prompt still rejects with prompt_not_found
#[test]
fn the_bundled_prompt_answers_while_the_registry_is_down() {
    let registry = Arc::new(Registry::default());
    let bundled = Prompt {
        name: "triage".to_owned(),
        version: "bundled-1".to_owned(),
        text: "Sort the ticket.".to_owned(),
        label: None,
    };
    let kept = bundled.clone();
    let fallback: PromptFallbackFn = Arc::new(move |reference: &PromptRef| Prompt {
        name: reference.name.clone(),
        ..kept.clone()
    });
    let mut options = CachedPromptSourceOptions::new(60_000, Arc::new(Now::default()));
    options.fallback = Some(fallback);
    let prompts = cached_prompt_source(registry.clone(), options);
    let seven = PromptRef::name("triage").version("7");

    let missing = block_on(prompts.get(&seven)).expect_err("not found");
    assert_eq!(
        missing.downcast_ref::<PromptNotFound>().map(PromptNotFound::code),
        Some("prompt_not_found")
    );
    registry.down.store(true, Ordering::SeqCst);
    assert_eq!(block_on(prompts.get(&seven)).expect("the fallback"), bundled);
    // A reference names a version or a label, never both.
    let both = PromptRef::name("triage").version("7").label("production");
    let refused = block_on(prompts.get(&both)).expect_err("refused");
    assert_eq!(
        refused.downcast_ref::<LugosError>().map(|error| error.code),
        Some(ErrorCode::ConfigInvalid)
    );
}
