// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/make-a-run-durable.test.ts
//!
//! Task: survive a crash. A durable run hands each save point to a `SavePort` the application
//! supplies (here an in-memory record): checkpoints of its state, a journal entry before and after
//! each write or external tool call, and its end. After a crash, the run resumes from its last
//! checkpoint with the journal, so that a tool call with a saved outcome never runs twice, and one
//! that may have run asks a human first. A Rust save port cannot throw: a failed save is an `Err`.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, CheckpointPoint, Effect,
    ErrorCode, FinishReason, IdGen, JournalEntry, ModelPort, ModelStreamPart, ReportedUsage,
    RunEnd, RunOptions, RunResult, Save, SavePort, Saved, SerializedRunState, SettledOutcome,
    StopReason, ToolCall, ToolOutput, UnifiedFinishReason, Usage, define_agent,
    request_byte_length,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, tool};

/// Ids `<prefix>1`, `<prefix>2`, … in order.
struct SequentialIds(&'static str, AtomicU64);

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!("{}{}", self.0, self.1.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

/// How the application's record answers a save.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Ok,
    Lost,
    Throw,
}

/// The application's run record behind a `SavePort`: in memory here, a database row in practice.
struct MemoryRecord {
    journal: Vec<JournalEntry>,
    answer: Box<dyn Fn(&Save) -> Kind + Send + Sync>,
    saves: Mutex<Vec<Save>>,
}

fn memory_record(journal: Vec<JournalEntry>) -> Arc<MemoryRecord> {
    answering(journal, |_| Kind::Ok)
}

fn answering(
    journal: Vec<JournalEntry>,
    answer: impl Fn(&Save) -> Kind + Send + Sync + 'static,
) -> Arc<MemoryRecord> {
    Arc::new(MemoryRecord { journal, answer: Box::new(answer), saves: Mutex::new(Vec::new()) })
}

impl SavePort for MemoryRecord {
    fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<lugos_core::Written, BoxError>> {
        let kind = (self.answer)(&save);
        self.saves.lock().expect("unpoisoned").push(save);
        future::ready(match kind {
            Kind::Ok => Ok(lugos_core::Written::Ok),
            Kind::Lost => Ok(lugos_core::Written::Lost),
            Kind::Throw => Err("the database is down".into()),
        })
        .boxed()
    }
}

/// The name of a save point.
fn point(save: &Save) -> String {
    match save {
        Save::Checkpoint { point, .. } => {
            serde_json::to_value(point).expect("a point").as_str().expect("a string").to_owned()
        }
        Save::Interrupt { .. } => "interrupt".to_owned(),
        Save::Begin { .. } => "begin".to_owned(),
        Save::Settle { .. } => "settle".to_owned(),
        Save::End { .. } => "end".to_owned(),
        _ => "other".to_owned(),
    }
}

impl MemoryRecord {
    fn saved(&self) -> Vec<Save> {
        self.saves.lock().expect("unpoisoned").clone()
    }

    fn points(&self) -> Vec<String> {
        self.saved().iter().map(point).collect()
    }

    /// The first checkpoint saved at `at` (step 1's), as a recovery would read it back.
    fn checkpoint(&self, at: CheckpointPoint) -> SerializedRunState {
        let found = self.saved().into_iter().find_map(|save| match save {
            Save::Checkpoint { point, state } if point == at => Some(state),
            _ => None,
        });
        let state = found.expect("a checkpoint at that point");
        serde_json::from_value(serde_json::to_value(state).expect("JSON")).expect("a state")
    }
}

fn usage() -> Option<ReportedUsage> {
    Some(ReportedUsage {
        input_tokens: Some(10),
        output_tokens: Some(5),
        ..ReportedUsage::default()
    })
}

fn lookup_and_publish() -> Vec<ModelStreamPart> {
    let call = |call_id: &str, name: &str, input: &str| {
        ModelStreamPart::ToolCall(ToolCall {
            call_id: call_id.to_owned(),
            name: name.to_owned(),
            input: input.to_owned(),
        })
    };
    vec![
        call("c1", "lookup", "{}"),
        call("c2", "publish", r#"{"post":"hello"}"#),
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
            usage: usage(),
        },
    ]
}

fn say(text: &str) -> Vec<ModelStreamPart> {
    vec![
        ModelStreamPart::TextDelta { delta: text.to_owned() },
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
            usage: usage(),
        },
    ]
}

/// A blog agent: lookup reads, publish writes and forwards its idempotency key to the service.
struct Blog {
    agent: lugos_core::Agent,
    published: Arc<Mutex<Vec<String>>>,
    model: Arc<ScriptedModel>,
}

fn blog(turns: Vec<Vec<ModelStreamPart>>, idempotent: bool, effect: Effect) -> Blog {
    let published = Arc::new(Mutex::new(Vec::new()));
    let mut lookup = tool("lookup", |_, _| {
        future::ready(Ok(ToolOutput::Value(json!({ "draft": "hello" })))).boxed()
    });
    lookup.spec.description = "Read the draft.".to_owned();
    let keys = Arc::clone(&published);
    let mut publish = tool("publish", move |_, ctx: lugos_core::ToolContext| {
        // e.g. sent as an Idempotency-Key header
        keys.lock().expect("unpoisoned").push(ctx.idempotency_key.clone());
        future::ready(Ok(ToolOutput::Value(json!({ "url": "/posts/1" })))).boxed()
    });
    publish.spec.description = "Publish a post.".to_owned();
    (publish.effect, publish.idempotent) = (effect, idempotent);
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = AgentOptions::default();
    options.name = "blog".to_owned();
    options.tools = vec![lookup.arc(), publish.arc()];
    options.ids = Some(Arc::new(SequentialIds("blog-", AtomicU64::new(0))));
    let agent = define_agent(model.clone(), Budget::new(4), options).expect("a valid agent");
    Blog { agent, published, model }
}

fn durable(record: &Arc<MemoryRecord>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(Arc::clone(record) as Arc<dyn SavePort>);
    options
}

fn events_of(run: lugos_core::RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

fn result_of(run: lugos_core::RunHandle) -> RunResult {
    block_on(run.result())
}

/// Whether `actual` has every field of `expected`, recursively; arrays match element by element.
fn matches(actual: &Value, expected: &Value) -> bool {
    match (actual, expected) {
        (Value::Object(actual), Value::Object(expected)) => expected
            .iter()
            .all(|(key, value)| actual.get(key).is_some_and(|found| matches(found, value))),
        (Value::Array(actual), Value::Array(expected)) => {
            actual.len() == expected.len()
                && actual.iter().zip(expected).all(|(found, value)| matches(found, value))
        }
        _ => actual == expected,
    }
}

/// The last message of the first request a model received, as JSON.
fn last_message_sent(model: &ScriptedModel) -> Value {
    let sent = model.sent();
    serde_json::to_value(sent[0].messages.last().expect("a message")).expect("JSON")
}

/// given a durable run with a read and a write tool, when it runs, then it saves checkpoints, a
/// begin and a settle around the write call only, and its end; tools get runId:step:index as
/// idempotency key
#[test]
fn a_durable_run_saves_checkpoints_and_journals_write_calls() {
    let Blog { agent, published, .. } =
        blog(vec![lookup_and_publish(), say("Published.")], false, Effect::Write);
    let record = memory_record(Vec::new());

    let result =
        result_of(agent.run("Publish my draft.", durable(&record)).expect("the run starts"));
    // An external tool (one that calls another service) is journaled the same way.
    let external = blog(vec![lookup_and_publish(), say("Published.")], false, Effect::External);
    let external_record = memory_record(Vec::new());
    result_of(
        external.agent.run("Publish my draft.", durable(&external_record)).expect("the run starts"),
    );
    assert_eq!(external_record.points(), record.points());

    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(
        record.points(),
        ["created", "model", "reply", "begin", "settle", "model", "reply", "end"]
    );
    assert_eq!(*published.lock().expect("unpoisoned"), ["blog-1:1:1"]);
    let saves = record.saved();
    let begin = JournalEntry { key: "blog-1:1:1".to_owned(), attempt: None, outcome: None };
    assert_eq!(saves[3], Save::Begin { entry: begin });
    let Save::Settle { entry } = &saves[4] else { panic!("a settle") };
    assert_eq!(
        entry.outcome,
        Some(SettledOutcome::Returned { value: json!({ "url": "/posts/1" }), usage: None })
    );
    for point in [CheckpointPoint::Created, CheckpointPoint::Model, CheckpointPoint::Reply] {
        assert_eq!(record.checkpoint(point).saved, Some(Saved { point }));
    }
    let Some(Save::End { end, .. }) = saves.last() else { panic!("an end") };
    assert_eq!(
        *end,
        RunEnd::Stopped { stop_reason: StopReason::End, output: Some(json!("Published.")) }
    );
}

/// given a crash after the reply checkpoint, with the journal holding the outcome of the write
/// call, when the run resumes from the checkpoint, then publish does not run again and the model
/// receives the saved outcome
#[test]
fn a_saved_outcome_is_never_run_again() {
    let original = blog(vec![lookup_and_publish(), say("Published.")], false, Effect::Write);
    let first = memory_record(Vec::new());
    result_of(original.agent.run("Publish my draft.", durable(&first)).expect("the run starts"));
    let journal: Vec<JournalEntry> = first
        .saved()
        .into_iter()
        .filter_map(|save| match save {
            Save::Settle { entry } => Some(entry),
            _ => None,
        })
        .collect();

    let recovered = blog(vec![say("Published.")], false, Effect::Write);
    let again = memory_record(journal);
    let checkpoint = first.checkpoint(CheckpointPoint::Reply);
    let resumed = recovered.agent.resume(&checkpoint, Approvals::new(), durable(&again));
    let result = result_of(resumed.expect("the run resumes"));

    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert!(recovered.published.lock().expect("unpoisoned").is_empty());
    assert!(matches(
        &last_message_sent(&recovered.model),
        &json!({
            "role": "tool",
            "content": [
                { "name": "lookup" },
                { "name": "publish", "kind": "value", "output": { "url": "/posts/1" } },
            ],
        })
    ));
}

/// given a crash during the write call (its begin is journaled, not its outcome), when the run
/// resumes, then it asks a human whether to retry: approved runs it once with the same key,
/// denied tells the model tool_outcome_unknown
#[test]
fn a_call_that_may_have_run_asks_a_human() {
    let original = blog(vec![lookup_and_publish(), say("Published.")], false, Effect::Write);
    let first = memory_record(Vec::new());
    result_of(original.agent.run("Publish my draft.", durable(&first)).expect("the run starts"));
    let begun = vec![JournalEntry { key: "blog-1:1:1".to_owned(), attempt: None, outcome: None }];
    let checkpoint = first.checkpoint(CheckpointPoint::Reply);

    let recovering = blog(Vec::new(), false, Effect::Write);
    let begun_record = memory_record(begun.clone());
    let events = events_of(
        recovering
            .agent
            .resume(&checkpoint, Approvals::new(), durable(&begun_record))
            .expect("the run resumes"),
    );
    assert!(recovering.published.lock().expect("unpoisoned").is_empty());
    let (request, state) = events
        .iter()
        .find_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((request.clone(), state.clone())),
            _ => None,
        })
        .expect("an unknown-outcome request");
    assert!(matches(
        &serde_json::to_value(&request).expect("JSON"),
        &json!({
            "reason": "publish may have run: its outcome is unknown",
            "call": { "callId": "c2", "name": "publish" },
            "effect": "write",
            "outcomeUnknown": { "key": "blog-1:1:1" },
        })
    ));
    let state: SerializedRunState =
        serde_json::from_value(serde_json::to_value(&*state).expect("JSON")).expect("a state");
    let request_id = request.request_id;

    let retried = blog(vec![say("Published.")], false, Effect::Write);
    let retry = memory_record(begun.clone());
    let approved = ApprovalAnswer::Approved { input: None, content: None };
    let approvals = Approvals::from([(request_id.clone(), approved)]);
    result_of(retried.agent.resume(&state, approvals, durable(&retry)).expect("the run resumes"));
    assert_eq!(*retried.published.lock().expect("unpoisoned"), ["blog-1:1:1"]);
    let begin = retry.saved().into_iter().find(|save| point(save) == "begin");
    let entry = JournalEntry {
        key: "blog-1:1:1".to_owned(),
        attempt: Some(request_id.clone()),
        outcome: None,
    };
    assert_eq!(begin, Some(Save::Begin { entry }));

    let refused = blog(vec![say("Not published.")], false, Effect::Write);
    let denied =
        ApprovalAnswer::Denied { reason: Some("check the site first".to_owned()), action: None };
    let approvals = Approvals::from([(request_id, denied)]);
    let refusal = memory_record(begun);
    result_of(refused.agent.resume(&state, approvals, durable(&refusal)).expect("the run resumes"));
    assert!(refused.published.lock().expect("unpoisoned").is_empty());
    assert!(matches(
        &last_message_sent(&refused.model),
        &json!({
            "role": "tool",
            "content": [
                {},
                {
                    "name": "publish",
                    "kind": "error",
                    "output": { "code": "tool_outcome_unknown", "message": "check the site first" },
                },
            ],
        })
    ));
}

/// given an idempotent write tool whose call may have run, when the run resumes, then it runs
/// again with the same key without asking anyone
#[test]
fn an_idempotent_call_runs_again_without_asking() {
    let original = blog(vec![lookup_and_publish(), say("Published.")], true, Effect::Write);
    let first = memory_record(Vec::new());
    result_of(original.agent.run("Publish my draft.", durable(&first)).expect("the run starts"));

    let recovered = blog(vec![say("Published.")], true, Effect::Write);
    let begun = memory_record(vec![JournalEntry {
        key: "blog-1:1:1".to_owned(),
        attempt: None,
        outcome: None,
    }]);
    let checkpoint = first.checkpoint(CheckpointPoint::Reply);
    let events = events_of(
        recovered.agent.resume(&checkpoint, Approvals::new(), durable(&begun)).expect("resumes"),
    );

    assert!(!events.iter().any(|event| matches!(event, AgentEvent::Interrupt { .. })));
    assert_eq!(*recovered.published.lock().expect("unpoisoned"), ["blog-1:1:1"]);
    assert!(matches!(
        events.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));
}

/// given a crash during a model call, when the run resumes from its model checkpoint, then the
/// lost model call is charged at its worst case but is not a step
#[test]
fn a_lost_model_call_is_charged_but_is_not_a_step() {
    let writer = |model: Arc<dyn ModelPort>| {
        let mut options = AgentOptions::<()>::default();
        options.name = "writer".to_owned();
        options.ids = Some(Arc::new(SequentialIds("w-", AtomicU64::new(0))));
        define_agent(model, Budget::new(1), options).expect("a valid agent")
    };
    let original = Arc::new(ScriptedModel::new(vec![say("Draft.")]));
    let first = memory_record(Vec::new());
    result_of(writer(original.clone()).run("Write.", durable(&first)).expect("the run starts"));
    let lost_request = original.sent()[0].clone();

    let again = Arc::new(ScriptedModel::new(vec![say("Draft.")]));
    let checkpoint = first.checkpoint(CheckpointPoint::Model);
    let fresh = memory_record(Vec::new());
    let events = events_of(
        writer(again.clone())
            .resume(&checkpoint, Approvals::new(), durable(&fresh))
            .expect("resumes"),
    );

    let charged = Usage {
        input_tokens: request_byte_length(&lost_request),
        output_tokens: 0,
        estimated: true,
        ..Usage::default()
    };
    assert_eq!(
        events[1..3],
        [AgentEvent::Usage { usage: charged }, AgentEvent::StepStarted { step: 1 }]
    );
    assert_eq!(again.sent().len(), 1);
    assert!(matches!(
        events.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));
}

/// given a save answered lost or a save that throws, when the run reaches it, then the run ends
/// with run.error lease_lost or run_store_failed, a value; and a checkpoint resumes only with
/// durable
#[test]
fn a_lost_lease_or_a_failed_store_ends_the_run() {
    let lost_record =
        answering(Vec::new(), |save| if point(save) == "model" { Kind::Lost } else { Kind::Ok });
    let lost = result_of(
        blog(vec![say("Hi.")], false, Effect::Write)
            .agent
            .run("Hi", durable(&lost_record))
            .expect("the run starts"),
    );
    assert_eq!(
        serde_json::to_value(lost.error).expect("JSON"),
        json!({ "name": "LugosError", "message": "another execution holds the run", "code": "lease_lost" })
    );

    let down_record =
        answering(Vec::new(), |save| if point(save) == "reply" { Kind::Throw } else { Kind::Ok });
    let down = result_of(
        blog(vec![say("Hi.")], false, Effect::Write)
            .agent
            .run("Hi", durable(&down_record))
            .expect("the run starts"),
    );
    assert_eq!(
        serde_json::to_value(down.error).expect("JSON"),
        json!({ "name": "LugosError", "message": "the database is down", "code": "run_store_failed" })
    );

    let first = memory_record(Vec::new());
    result_of(
        blog(vec![say("Hi.")], false, Effect::Write)
            .agent
            .run("Hi", durable(&first))
            .expect("the run starts"),
    );
    let checkpoint = first.checkpoint(CheckpointPoint::Model);
    let refused = blog(Vec::new(), false, Effect::Write).agent.resume(
        &checkpoint,
        Approvals::new(),
        RunOptions::default(),
    );
    assert_eq!(refused.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));
}
