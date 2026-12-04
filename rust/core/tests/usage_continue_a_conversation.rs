// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/continue-a-conversation.test.ts
//!
//! Task: keep a chat's history across runs. The application supplies a `ConversationStore` (here
//! an in-memory one written in a few lines); each run of a conversation loads its last exchanges
//! before the first model call and appends its own exchange when it ends with an answer.

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, Approvals, BoxError, Budget, Conversation,
    ConversationExchange, ConversationStore, Effect, ErrorCode, ModelPort, ModelRequest,
    ModelStreamPart, OutputSchema, RunHandle, RunOptions, SerializedRunState, Tool, ToolContext,
    ToolOutput, ToolSpec, define_agent,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A scripted model: model call n streams turn n and keeps the request it received.
struct ScriptedModel {
    turns: Vec<Value>,
    requests: Mutex<Vec<ModelRequest>>,
}

fn scripted_model(turns: Vec<Value>) -> Arc<ScriptedModel> {
    Arc::new(ScriptedModel { turns, requests: Mutex::new(Vec::new()) })
}

impl ScriptedModel {
    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().expect("unpoisoned").clone()
    }
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        requests.push(request);
        let turn = self.turns.get(requests.len() - 1).cloned().expect("a scripted turn");
        let parts: Vec<ModelStreamPart> = serde_json::from_value(turn).expect("stream parts");
        stream::iter(parts).boxed()
    }
}

fn say(text: &str) -> Value {
    json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

/// An in-memory store: one append per run id, the last `last` exchanges in append order.
#[derive(Default)]
struct MemoryStore {
    fail: Option<&'static str>,
    conversations: Mutex<HashMap<String, Vec<ConversationExchange>>>,
    loads: Mutex<Vec<(String, usize)>>,
}

fn memory_store(fail: Option<&'static str>) -> Arc<MemoryStore> {
    Arc::new(MemoryStore { fail, ..MemoryStore::default() })
}

impl MemoryStore {
    fn held(&self, id: &str) -> Option<Vec<ConversationExchange>> {
        self.conversations.lock().expect("unpoisoned").get(id).cloned()
    }
}

impl ConversationStore for MemoryStore {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        self.loads.lock().expect("unpoisoned").push((conversation_id.to_owned(), last));
        let held = self.held(conversation_id).unwrap_or_default();
        let fail = self.fail == Some("load");
        async move {
            if fail {
                return Err("the database is down".into());
            }
            Ok(held[held.len().saturating_sub(last)..].to_vec())
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        async move {
            if self.fail == Some("append") {
                return Err("the database is down".into());
            }
            let mut conversations = self.conversations.lock().expect("unpoisoned");
            let held = conversations.entry(conversation_id.to_owned()).or_default();
            if !held.iter().any(|each| each.run_id == exchange.run_id) {
                held.push(exchange);
            }
            Ok(())
        }
        .boxed()
    }
}

fn text(role: &str, value: &str) -> Value {
    json!({ "role": role, "content": [{ "type": "text", "text": value }] })
}

fn conversation(store: &Arc<MemoryStore>, id: &str) -> RunOptions {
    let mut options = RunOptions::default();
    let store: Arc<dyn ConversationStore> = store.clone();
    options.conversation = Some(Conversation::new(store, Some(id.to_owned())));
    options
}

fn events_of(run: RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

fn chat(model: Arc<ScriptedModel>, budget: Budget) -> lugos_core::Agent {
    let mut options = AgentOptions::<()>::default();
    options.name = "chat".to_owned();
    define_agent(model, budget, options).expect("a valid agent")
}

fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("a JSON form")
}

/// given a chat kept in a conversation store, when runs continue it, then each request holds the
/// system message, the stored exchanges and the new input (the last 10, or `last`), only answers
/// are stored, as the JSON the model sent, a store that rejects ends the run with
/// conversation_failed, and a mistake throws LugosConfigError before any store call
#[test]
fn runs_continue_a_chat_kept_in_a_conversation_store() {
    // A second run of the same conversation sends the first exchange before its input; without
    // `last`, a run loads the last 10 exchanges.
    {
        let store = memory_store(None);
        let model = scripted_model(vec![say("Hello Ada."), say("You are Ada.")]);
        let mut options = AgentOptions::<()>::default();
        options.name = "chat".to_owned();
        options.instructions = Some("Be brief.".to_owned());
        let chat = define_agent(model.clone(), Budget::new(1), options).expect("a valid agent");

        let first =
            events_of(chat.run("I am Ada.", conversation(&store, "conv-1")).expect("starts"));
        block_on(chat.run("Who am I?", conversation(&store, "conv-1")).expect("starts").result());

        assert_eq!(
            to_json(&model.requests()[1].messages),
            json!([
                { "role": "system", "content": "Be brief." },
                text("user", "I am Ada."),
                text("assistant", "Hello Ada."),
                text("user", "Who am I?"),
            ])
        );
        let run_id = match &first[0] {
            AgentEvent::RunStarted { run_id, .. } => run_id.clone(),
            _ => String::new(),
        };
        let held = store.held("conv-1").expect("conv-1 is stored");
        assert_eq!(
            to_json(&held[0]),
            json!({ "runId": run_id, "input": "I am Ada.", "output": "Hello Ada." })
        );
        assert_eq!(held.len(), 2);
        // Without `last`, a run loads the last 10 exchanges.
        assert_eq!(
            *store.loads.lock().expect("unpoisoned"),
            vec![("conv-1".to_owned(), 10), ("conv-1".to_owned(), 10)]
        );
    }
    // With `last: 2`, only the last two exchanges are sent; an output that is not a string goes
    // back as its JSON text.
    {
        let store = memory_store(None);
        let held: Vec<ConversationExchange> = serde_json::from_value(json!([
            { "runId": "r1", "input": "Q1", "output": "A1" },
            { "runId": "r2", "input": "Q2", "output": "A2" },
            { "runId": "r3", "input": "Card?", "output": { "title": "Ada", "year": 1843 } },
        ]))
        .expect("exchanges");
        store.conversations.lock().expect("unpoisoned").insert("conv-2".to_owned(), held);
        let model = scripted_model(vec![say("Noted.")]);

        let mut options = conversation(&store, "conv-2");
        if let Some(conversation) = options.conversation.as_mut() {
            conversation.last = 2;
        }
        block_on(
            chat(model.clone(), Budget::new(1)).run("Next?", options).expect("starts").result(),
        );

        assert_eq!(
            to_json(&model.requests()[0].messages),
            json!([
                text("user", "Q2"),
                text("assistant", "A2"),
                text("user", "Card?"),
                text("assistant", r#"{"title":"Ada","year":1843}"#),
                text("user", "Next?"),
            ])
        );
    }
    // With an output schema that transforms the answer, the store holds the JSON the model sent.
    {
        // The check turns `{ at }` into the date alone.
        let schema = json!({ "type": "object" }).as_object().cloned().expect("an object");
        let as_date = OutputSchema::new(schema, |value| match value["at"].as_str() {
            Some(at) => Ok(json!(at)),
            None => Err(vec!["not a date".to_owned()]),
        });
        let store = memory_store(None);
        let model = scripted_model(vec![say(r#"{"at":"2026-12-24T19:00:00.000Z"}"#)]);
        let mut options = AgentOptions::<()>::default();
        options.name = "planner".to_owned();
        options.output = Some(as_date);
        let planner = define_agent(model, Budget::new(1), options).expect("a valid agent");

        let run = planner.run("When is dinner?", conversation(&store, "conv-3"));
        let result = block_on(run.expect("the run starts").result());

        assert_eq!(result.output, Some(json!("2026-12-24T19:00:00.000Z")));
        let held = store.held("conv-3").expect("conv-3 is stored");
        assert_eq!(held[0].output, json!({ "at": "2026-12-24T19:00:00.000Z" }));
    }
    // Runs that do not end with an answer append nothing: only an answer becomes history.
    {
        let store = memory_store(None);
        let mut budget = Budget::new(1);
        budget.max_input_tokens = Some(1000);
        let leave = AbortController::new();
        leave.abort();

        // An empty script fails the model call.
        let failing =
            scripted_model(vec![json!([{ "type": "error", "error": { "message": "no turn" } }])]);
        block_on(
            chat(failing, budget)
                .run("fails", conversation(&store, "conv-4"))
                .expect("starts")
                .result(),
        );
        let mut aborted = conversation(&store, "conv-4");
        aborted.signal = Some(leave.signal());
        let never = chat(scripted_model(vec![say("never")]), budget);
        block_on(never.run("aborted", aborted).expect("starts").result());
        let long = "x".repeat(2000);
        let never = chat(scripted_model(vec![say("never")]), budget);
        block_on(never.run(long, conversation(&store, "conv-4")).expect("starts").result());

        assert_eq!(store.held("conv-4"), None);
    }
    // A store that rejects its load or its append ends the run with run.error
    // conversation_failed: the answer counts only once it is stored.
    {
        let failed_load = scripted_model(vec![say("never sent")]);
        let run = chat(failed_load.clone(), Budget::new(1))
            .run("Q", conversation(&memory_store(Some("load")), "conv-5"));
        let loading = events_of(run.expect("the run starts"));
        assert_eq!(
            to_json(&loading.last()),
            json!({
                "type": "run.error",
                "error": { "name": "LugosError", "message": "the database is down", "code": "conversation_failed" },
            })
        );
        assert!(failed_load.requests().is_empty());

        let run = chat(scripted_model(vec![say("Lost.")]), Budget::new(1))
            .run("Q", conversation(&memory_store(Some("append")), "conv-5"));
        let appending = events_of(run.expect("the run starts"));
        let last = to_json(&appending.last());
        assert_eq!(last["type"], json!("run.error"));
        assert_eq!(last["error"]["code"], json!("conversation_failed"));
        assert!(!appending.iter().any(|event| matches!(event, AgentEvent::RunFinished { .. })));
    }
    // Mistakes throw LugosConfigError before any store call.
    {
        let store = memory_store(None);
        let model = scripted_model(vec![json!([
            { "type": "tool-call", "callId": "c1", "name": "ask", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 1, "outputTokens": 1 } },
        ])]);
        let mut options = AgentOptions::<()>::default();
        options.name = "chat".to_owned();
        options.tools = vec![Arc::new(Ask)];
        let chat = define_agent(model, Budget::new(2), options).expect("a valid agent");
        let refused = |options: RunOptions| chat.run("Q", options).err().map(|error| error.code);

        let shared: Arc<dyn ConversationStore> = store.clone();
        for id in [None, Some(String::new())] {
            let mut options = RunOptions::default();
            options.conversation = Some(Conversation::new(Arc::clone(&shared), id));
            assert_eq!(refused(options), Some(ErrorCode::ConfigInvalid));
        }
        // `last` is a `usize`: a negative or fractional count does not compile, and 0 is refused.
        let mut options = conversation(&store, "conv-6");
        if let Some(conversation) = options.conversation.as_mut() {
            conversation.last = 0;
        }
        assert_eq!(refused(options), Some(ErrorCode::ConfigInvalid));
        assert!(store.loads.lock().expect("unpoisoned").is_empty());

        let paused = chat.run("Q", conversation(&store, "conv-6")).expect("starts");
        let paused = block_on(paused.result());
        let resume: SerializedRunState =
            serde_json::from_value(to_json(&paused.state)).expect("a state");
        let request_id = resume.approvals[0].request_id.clone();
        let approvals: Approvals =
            serde_json::from_value(json!({ request_id: { "answer": "approved" } })).expect("ok");
        let resumed = chat.resume(&resume, approvals, conversation(&store, "conv-7"));
        assert_eq!(resumed.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));
    }
}

/// A tool that needs approval.
struct Ask;

impl Tool for Ask {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({ "name": "ask", "description": "Ask the user.", "inputSchema": { "type": "object" } }))
            .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        futures::future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        futures::future::ready(Ok(ToolOutput::Value(json!("asked")))).boxed()
    }
}
