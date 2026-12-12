// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/keep-a-conversation-across-runs.test.ts
//!
//! Task: keep a conversation across runs. The handler holds the store, and `start` names the
//! conversation with the application's own id, never with the client's thread id alone.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_ag_ui::{
    AguiHandlerOptions, AguiRequestContext, AguiResume, AguiStart, AguiStartContext, AguiStarted,
    agui_handler,
};
use lugos_core::{BoxError, ConversationExchange, ConversationStore, HttpRequest, ModelRequest};
use lugos_testing::memory_conversation_store;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Heard, Seen, Tasks, approved, done, paused, posted, publish, push, read_text, recording, reply,
    run_body, scripted, seen,
};

/// A store that logs each load and append, over the in-memory store of `lugos-testing`.
struct LoggedStore {
    inner: Arc<dyn ConversationStore>,
    log: Seen<Value>,
}

impl LoggedStore {
    fn new() -> Arc<Self> {
        Arc::new(Self { inner: Arc::new(memory_conversation_store()), log: Seen::default() })
    }
}

impl ConversationStore for LoggedStore {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        push(&self.log, json!(["load", id, last]));
        self.inner.load(id, last)
    }

    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        push(&self.log, json!(["append", id, exchange.input, exchange.output]));
        self.inner.append(id, exchange)
    }
}

/// A request from `user` on `thread_id`, with one user message.
fn asking(user: Option<&str>, thread_id: &str, run_id: &str, text: &str) -> (HttpRequest, Value) {
    let mut body = run_body(run_id);
    body["threadId"] = json!(thread_id);
    body["messages"] = json!([{ "id": format!("m-{run_id}"), "role": "user", "content": text }]);
    let mut request = posted(&body);
    request.headers.extend(user.map(|user| ("x-user".to_owned(), user.to_owned())));
    (request, body)
}

/// `start` as an application writes it: the last user message as input, and the conversation of
/// this user on this thread, encoded without ambiguity. An anonymous visitor gets no history.
fn start(ctx: AguiStartContext) -> BoxFuture<'static, Result<AguiStarted, BoxError>> {
    let last = ctx.body.messages.last().and_then(|last| last.rest["content"].as_str());
    let mut start = AguiStart::new(last.unwrap_or_default(), ());
    let user = ctx.request.headers.iter().find(|(name, _)| name == "x-user");
    start.conversation_id = user.map(|(_, user)| conversation(user, &ctx.body.thread_id));
    done(start.into())
}

fn conversation(user: &str, thread_id: &str) -> String {
    json!([user, thread_id]).to_string()
}

/// The role and text of each message a model call received.
fn transcript(request: &ModelRequest) -> Vec<String> {
    let messages = json!(request.messages);
    let said = messages.as_array().into_iter().flatten().flat_map(|message| {
        let parts = message["content"].as_array().cloned().unwrap_or_default();
        let role = message["role"].as_str().unwrap_or_default().to_owned();
        parts
            .into_iter()
            .map(move |part| format!("{role}: {}", part["text"].as_str().unwrap_or_default()))
    });
    said.collect()
}

/// given a handler with a conversation store and a start hook that names each user's conversation,
/// when the same user asks twice on a thread, then the second model call sees the first exchange,
/// and another thread or an anonymous visitor starts afresh
#[test]
fn the_second_run_sees_the_first_exchange() {
    let (tasks, store) = (Tasks::default(), LoggedStore::new());
    let said = ["Lyon.", "About 520,000.", "Hi.", "Hi."];
    let (agent, model) = scripted(said.map(|text| reply(&[text], &[])).to_vec(), Vec::new());
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.conversations = Some(store.clone());
    let handle = agui_handler(options);

    for (user, thread_id, run_id, text) in [
        (Some("ada"), "thread-1", "run-1", "Where is lugos from?"),
        (Some("ada"), "thread-1", "run-2", "How many people live there?"),
        (Some("ada"), "thread-2", "run-3", "Hello"),
        (None, "thread-1", "run-4", "Hello"),
    ] {
        let (request, _) = asking(user, thread_id, run_id, text);
        let response = tasks.block_on(handle(request, Default::default()));
        assert!(tasks.block_on(read_text(response.body)).contains("RUN_FINISHED"));
    }

    let requests = model.requests();
    let second =
        ["user: Where is lugos from?", "assistant: Lyon.", "user: How many people live there?"];
    assert_eq!(transcript(&requests[1]), second);
    assert_eq!(transcript(&requests[2]), ["user: Hello"]);
    assert_eq!(transcript(&requests[3]), ["user: Hello"]);
    // Without a conversation id the store is never called, whatever the client's threadId.
    let (first, other) = (conversation("ada", "thread-1"), conversation("ada", "thread-2"));
    assert_eq!(
        seen(&store.log),
        [
            json!(["load", first, 10]),
            json!(["append", first, "Where is lugos from?", "Lyon."]),
            json!(["load", first, 10]),
            json!(["append", first, "How many people live there?", "About 520,000."]),
            json!(["load", other, 10]),
            json!(["append", other, "Hello", "Hi."]),
        ]
    );
}

/// given a run that paused on an approval, when a resume hook passes on start's answer with another
/// conversation id, then the resumed run still appends to the conversation of the run it resumes
/// and to no other
#[test]
fn a_resumed_run_keeps_its_own_conversation() {
    let (tasks, store, heard) = (Tasks::default(), LoggedStore::new(), Heard::default());
    let script = vec![reply(&[], &[("call-1", "publish", "{}")]), reply(&["Published."], &[])];
    let (agent, _) = scripted(script, vec![publish()]);
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    options.conversations = Some(store.clone());
    options.interrupts = Some(recording(&heard));
    let recorded = heard.clone();
    // A resume has no conversation id to give: the stored run carries its conversation.
    options.resume = Some(Arc::new(move |ctx: AguiRequestContext| {
        let AguiRequestContext { request, body } = ctx;
        let started = start(AguiStartContext { request, body, resuming: true });
        let (request, state) = paused(&recorded);
        async move {
            let context = match started.await? {
                AguiStarted::Start(start) => start.context,
                _ => Arc::new(()),
            };
            Ok(AguiResume::new(state, approved(&request), context).into())
        }
        .boxed()
    }));
    let handle = agui_handler(options);
    let (request, _) = asking(Some("ada"), "thread-1", "run-1", "Publish");
    let first = tasks.block_on(handle(request, Default::default()));
    tasks.block_on(read_text(first.body));

    let (mut request, mut body) = asking(Some("ada"), "thread-other", "run-2", "Publish");
    let interrupt = paused(&heard).0.request_id;
    body["resume"] = json!([{ "interruptId": interrupt, "status": "resolved" }]);
    request.body = body.to_string().into_bytes();
    let resumed = tasks.block_on(handle(request, Default::default()));

    let text = tasks.block_on(read_text(resumed.body));
    assert!(text.contains(r#""result":"Published.""#));
    let first = conversation("ada", "thread-1");
    assert_eq!(
        seen(&store.log),
        [json!(["load", first, 10]), json!(["append", first, "Publish", "Published."])]
    );
    let other = conversation("ada", "thread-other");
    assert!(tasks.block_on(store.inner.load(&other, 10)).expect("a load").is_empty());
}
