// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Doubles shared by the tests: counting ports, a memory cache, a hand-moved clock, a counting
//! prompt source, gates, and the bridge to `lugos-testing`'s prompt-source shape.
#![allow(dead_code)]

use futures::channel::oneshot;
use futures::future::{BoxFuture, FutureExt, Shared};
use futures::stream::{BoxStream, StreamExt};
use lugos_core::{BoxError, Clock, Message, ModelPort, ModelRequest, ModelStreamPart, UserPart};
use lugos_models::{ModelCache, Prompt, PromptRef, PromptSource};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

/// A model stream part from its JSON form, as the reference writes it.
pub fn part(value: Value) -> ModelStreamPart {
    serde_json::from_value(value).expect("a model stream part")
}

/// Model stream parts from their JSON forms.
pub fn parts(values: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(values).expect("model stream parts")
}

/// A `finish` part with unified `stop` and this usage.
pub fn stop(input: u64, output: u64) -> ModelStreamPart {
    part(json!({
        "type": "finish",
        "finishReason": { "unified": "stop" },
        "usage": { "inputTokens": input, "outputTokens": output },
    }))
}

/// A model call as an agent sends it: the user's text, no tools, plain text out.
pub fn request(text: &str) -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages =
        vec![Message::User { content: vec![UserPart::Text { text: text.to_owned() }] }].into();
    request
}

/// Every part of a model call's stream.
pub fn collect(port: &dyn ModelPort, request: ModelRequest) -> Vec<ModelStreamPart> {
    futures::executor::block_on(port.stream(request).collect())
}

/// What a counting port streams for each model call.
pub type Behaviour = Arc<dyn Fn(ModelRequest) -> BoxStream<'static, ModelStreamPart> + Send + Sync>;

/// A behaviour that streams `list`.
pub fn replying(list: Vec<ModelStreamPart>) -> Behaviour {
    Arc::new(move |_| futures::stream::iter(list.clone()).boxed())
}

/// A port that counts its model calls and answers each with its behaviour.
pub struct Counting {
    pub id: String,
    pub calls: AtomicUsize,
    pub behaviour: Behaviour,
}

impl Counting {
    pub fn new(id: &str, behaviour: Behaviour) -> Arc<Self> {
        Arc::new(Self { id: id.to_owned(), calls: AtomicUsize::new(0), behaviour })
    }

    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl ModelPort for Counting {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        (self.behaviour)(request)
    }
}

/// A cache over a map that records every key read and every write.
#[derive(Default)]
pub struct MemoryCache {
    pub entries: Mutex<Vec<(String, Vec<ModelStreamPart>)>>,
    pub reads: Mutex<Vec<String>>,
    pub writes: Mutex<Vec<(String, Vec<ModelStreamPart>)>>,
}

impl MemoryCache {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn reads(&self) -> Vec<String> {
        lock(&self.reads).clone()
    }

    pub fn writes(&self) -> Vec<(String, Vec<ModelStreamPart>)> {
        lock(&self.writes).clone()
    }
}

impl ModelCache for MemoryCache {
    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        lock(&self.reads).push(key.to_owned());
        let found =
            lock(&self.entries).iter().find(|(at, _)| at == key).map(|(_, parts)| parts.clone());
        futures::future::ready(Ok(found)).boxed()
    }

    fn set<'a>(
        &'a self,
        key: &'a str,
        parts: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        lock(&self.writes).push((key.to_owned(), parts.to_vec()));
        let mut entries = lock(&self.entries);
        entries.retain(|(at, _)| at != key);
        entries.push((key.to_owned(), parts.to_vec()));
        futures::future::ready(Ok(())).boxed()
    }
}

/// What a scripted cache's `get` answers.
pub type Stored = BoxFuture<'static, Result<Option<Vec<ModelStreamPart>>, BoxError>>;

/// A cache whose `get` and `set` answer with the caller's closures.
pub struct ScriptedCache {
    pub get: Box<dyn Fn() -> Stored + Send + Sync>,
    pub set: Box<dyn Fn() -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync>,
}

impl ModelCache for ScriptedCache {
    fn get<'a>(
        &'a self,
        _key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        (self.get)()
    }

    fn set<'a>(
        &'a self,
        _key: &'a str,
        _parts: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        (self.set)()
    }
}

pub fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A gate a test opens by hand: every future it gives completes once it is open.
#[derive(Clone)]
pub struct Gate {
    open: Arc<Mutex<Option<oneshot::Sender<()>>>>,
    opened: Shared<BoxFuture<'static, ()>>,
}

impl Gate {
    pub fn new() -> Self {
        let (sender, receiver) = oneshot::channel::<()>();
        let opened = receiver.map(|_| ()).boxed().shared();
        Self { open: Arc::new(Mutex::new(Some(sender))), opened }
    }

    pub fn open(&self) {
        if let Some(sender) = lock(&self.open).take() {
            sender.send(()).ok();
        }
    }

    pub fn wait(&self) -> BoxFuture<'static, ()> {
        self.opened.clone().boxed()
    }
}

/// A clock the test moves by hand.
#[derive(Default)]
pub struct ManualClock(pub AtomicU64);

impl ManualClock {
    pub fn set(&self, at: u64) {
        self.0.store(at, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// What a counting prompt source answers for a reference.
pub type Answer = Arc<dyn Fn(&PromptRef) -> Result<Prompt, BoxError> + Send + Sync>;

/// A source that records each reference it is asked, and waits for its gate if one is set.
pub struct CountingSource {
    pub calls: Mutex<Vec<PromptRef>>,
    pub gate: Mutex<Option<Gate>>,
    pub answer: Mutex<Answer>,
}

impl CountingSource {
    pub fn new(
        answer: impl Fn(&PromptRef) -> Result<Prompt, BoxError> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            calls: Mutex::default(),
            gate: Mutex::default(),
            answer: Mutex::new(Arc::new(answer)),
        })
    }

    pub fn calls(&self) -> Vec<PromptRef> {
        lock(&self.calls).clone()
    }

    pub fn gate(&self, gate: Option<Gate>) {
        *lock(&self.gate) = gate;
    }

    pub fn answer(
        &self,
        answer: impl Fn(&PromptRef) -> Result<Prompt, BoxError> + Send + Sync + 'static,
    ) {
        *lock(&self.answer) = Arc::new(answer);
    }
}

impl PromptSource for CountingSource {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        lock(&self.calls).push(reference.clone());
        let gate = lock(&self.gate).clone();
        async move {
            if let Some(gate) = gate {
                gate.wait().await;
            }
            let answer = lock(&self.answer).clone();
            answer(reference)
        }
        .boxed()
    }
}

/// The prompt `reference` resolves to at `version`, labelled as the reference.
pub fn prompt(reference: &PromptRef, version: &str) -> Prompt {
    Prompt {
        name: reference.name.clone(),
        version: version.to_owned(),
        text: format!("Sort the tickets (v{version})."),
        label: reference.label.clone(),
    }
}

/// An error with this message.
pub fn failure(message: &str) -> BoxError {
    message.into()
}

/// Waits `ticks` polls, waking itself each time, so concurrent work can progress in any chosen
/// order on any executor.
pub async fn after(ticks: usize) {
    let mut left = ticks;
    futures::future::poll_fn(move |context| {
        if left == 0 {
            return std::task::Poll::Ready(());
        }
        left -= 1;
        context.waker().wake_by_ref();
        std::task::Poll::Pending
    })
    .await;
}

/// `lugos-testing`'s prompt-source shape over a lugos-models source: the same fields, so the
/// contract checks a [`PromptSource`] through it.
pub struct Bridge<S>(pub S);

pub fn to_models(reference: &lugos_testing::PromptRef) -> PromptRef {
    let mut converted = PromptRef::name(&reference.name);
    converted.version.clone_from(&reference.version);
    converted.label.clone_from(&reference.label);
    converted
}

pub fn to_testing(prompt: Prompt) -> lugos_testing::Prompt {
    let Prompt { name, version, text, label } = prompt;
    lugos_testing::Prompt { name, version, text, label }
}

/// The memory source of `lugos-testing` as a lugos-models source.
pub struct Memory(pub lugos_testing::MemoryPromptSource);

impl PromptSource for Memory {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        use lugos_testing::PromptSourceShape;
        async move {
            let mut converted = lugos_testing::PromptRef::name(&reference.name);
            converted.version.clone_from(&reference.version);
            converted.label.clone_from(&reference.label);
            let lugos_testing::Prompt { name, version, text, label } =
                self.0.get(&converted).await?;
            Ok(Prompt { name, version, text, label })
        }
        .boxed()
    }
}

impl<S: PromptSource> lugos_testing::PromptSourceShape for Bridge<S> {
    fn get<'a>(
        &'a self,
        reference: &'a lugos_testing::PromptRef,
    ) -> BoxFuture<'a, Result<lugos_testing::Prompt, BoxError>> {
        async move { self.0.get(&to_models(reference)).await.map(to_testing) }.boxed()
    }
}

/// The code of a coded error: a core `LugosError`'s, or the text before `: ` of the others.
pub fn code_of(error: &BoxError) -> String {
    if let Some(error) = error.downcast_ref::<lugos_core::LugosError>() {
        return error.code.as_str().to_owned();
    }
    error.to_string().split(": ").next().unwrap_or_default().to_owned()
}

/// An agent named `name` on `model`, with `max_steps` steps and no tools.
pub fn agent(model: Arc<dyn ModelPort>, name: &str, max_steps: u64) -> lugos_core::Agent {
    agent_with(model, name, lugos_core::Budget::new(max_steps), vec![])
}

/// An agent named `name` on `model`, with `budget` and `tools`.
pub fn agent_with(
    model: Arc<dyn ModelPort>,
    name: &str,
    budget: lugos_core::Budget,
    tools: Vec<Arc<dyn lugos_core::Tool>>,
) -> lugos_core::Agent {
    let mut options = lugos_core::AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools;
    lugos_core::define_agent(model, budget, options).expect("a valid agent")
}

/// The result of a run of `agent` on `input`.
pub fn result(agent: &lugos_core::Agent, input: &str) -> lugos_core::RunResult {
    futures::executor::block_on(
        agent.run(input, lugos_core::RunOptions::default()).expect("the run starts").result(),
    )
}

/// The events of a run of `agent` on `input`, as JSON.
pub fn events(agent: &lugos_core::Agent, input: &str) -> Vec<Value> {
    let handle = agent.run(input, lugos_core::RunOptions::default()).expect("the run starts");
    let events: Vec<lugos_core::AgentEvent> = futures::executor::block_on(handle.collect());
    events.iter().map(|event| serde_json::to_value(event).expect("JSON")).collect()
}

/// A port and a limiter that write every step, in order, to one log.
pub struct Logged {
    pub log: Arc<Mutex<Vec<String>>>,
    pub port: Arc<Counting>,
    pub limiter: Arc<LoggingLimiter>,
}

impl Logged {
    pub fn new(behaviour: Behaviour) -> Self {
        let log = Arc::new(Mutex::new(Vec::new()));
        let written = log.clone();
        let port = Counting::new(
            "host:model",
            Arc::new(move |request| {
                lock(&written).push("port called".to_owned());
                behaviour(request)
            }),
        );
        Self { limiter: Arc::new(LoggingLimiter { log: log.clone() }), log, port }
    }

    pub fn log(&self) -> Vec<String> {
        lock(&self.log).clone()
    }

    pub fn releases(&self) -> usize {
        self.log().iter().filter(|line| *line == "release").count()
    }
}

/// A limiter that logs `acquire`, waits one poll, logs `acquired`, and returns a release that
/// logs `release`; it logs each usage it records.
pub struct LoggingLimiter {
    pub log: Arc<Mutex<Vec<String>>>,
}

impl lugos_models::RateLimiter for LoggingLimiter {
    fn acquire<'a>(
        &'a self,
        _request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<lugos_models::Release>, BoxError>> {
        async move {
            lock(&self.log).push("acquire".to_owned());
            after(1).await;
            lock(&self.log).push("acquired".to_owned());
            let log = self.log.clone();
            let release: lugos_models::Release =
                Box::new(move || lock(&log).push("release".to_owned()));
            Ok(Some(release))
        }
        .boxed()
    }

    fn record(&self, usage: &lugos_core::ReportedUsage, _request: &ModelRequest) {
        let usage = serde_json::to_string(usage).expect("JSON");
        lock(&self.log).push(format!("record {usage}"));
    }
}

/// A stream that never yields and never ends.
pub fn pending() -> Behaviour {
    Arc::new(|_| futures::stream::pending().boxed())
}

/// A tool answering each call with its call id's outcome in `calls` (`{ value }`, `{ content,
/// output }` or `{ error: { code, message } }`), as the fixtures' stub tools do.
pub struct StubTool {
    pub spec: lugos_core::ToolSpec,
    pub effect: lugos_core::Effect,
    pub calls: Value,
}

impl StubTool {
    /// A `read` tool whose every call returns `value`.
    pub fn returning(name: &str, value: Value) -> Arc<dyn lugos_core::Tool> {
        Arc::new(Self {
            spec: lugos_core::ToolSpec {
                name: name.to_owned(),
                description: "Look up an order.".to_owned(),
                input_schema: json!({ "type": "object" }).as_object().cloned().unwrap_or_default(),
            },
            effect: lugos_core::Effect::Read,
            calls: json!({ "*": { "value": value } }),
        })
    }
}

impl lugos_core::Tool for StubTool {
    fn spec(&self) -> lugos_core::ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> lugos_core::Effect {
        self.effect
    }

    fn execute(
        &self,
        _input: Value,
        ctx: lugos_core::ToolContext,
    ) -> BoxFuture<'static, Result<lugos_core::ToolOutput, BoxError>> {
        let call = self.calls.get(&ctx.call_id).or_else(|| self.calls.get("*")).cloned();
        let outcome = match call {
            Some(call) if call.get("value").is_some() => {
                Ok(lugos_core::ToolOutput::Value(call["value"].clone()))
            }
            // Tool content, the media fixtures' vocabulary (`{ content, output }`).
            Some(call) if call.get("content").is_some() => {
                let content = serde_json::from_value(call["content"].clone()).expect("parts");
                Ok(lugos_core::tool_content(content, call["output"].clone()))
            }
            Some(call) => {
                let code = serde_json::from_value(call["error"]["code"].clone())
                    .expect("a tool error code");
                let message = call["error"]["message"].as_str().unwrap_or_default();
                Ok(lugos_core::ToolOutput::Error(lugos_core::ToolError::new(code, message)))
            }
            None => Err(format!("no outcome for call {}", ctx.call_id).into()),
        };
        futures::future::ready(outcome).boxed()
    }
}
