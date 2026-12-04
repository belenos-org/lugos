// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/recovery.test.ts
//!
//! Durable runs, the core half of recovery (ADR 0008, sections 4 and 5): the journal around write
//! tool calls, unknown outcomes, and recovery from each checkpoint. A tool call still running when
//! the run ends is handed to `RunHandle::residual`, which the test drives to see it settle.

mod support;

use futures::FutureExt;
use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture, Either};
use futures::stream::BoxStream;
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalAnswer, Approvals, Budget, Conversation,
    ConversationExchange, Effect, ErrorCode, JournalEntry, Message, ModelPort, ModelRequest,
    ModelStreamPart, OutputSchema, RunHandle, RunOptions, Save, SerializedRunState, SettledOutcome,
    StopReason, StreamText, ToolContext, ToolErrorCode, ToolOutput, Usage, define_agent,
    request_byte_length,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use support::conversation_store::{StoreCall, StoreDouble};
use support::save_port::{SaveAnswer, SavePortDouble, save_port};
use support::{ScriptedModel, TestTool, object, settings, text, text_turn, tool, tool_turn};

type Log = Arc<Mutex<Vec<String>>>;
type Turns = Vec<Vec<ModelStreamPart>>;

fn push(log: &Log, entry: &str) {
    log.lock().expect("unpoisoned").push(entry.to_owned());
}

fn logged(log: &Log) -> Vec<String> {
    log.lock().expect("unpoisoned").clone()
}

/// Yields to the executor once.
async fn tick() {
    let mut yielded = false;
    future::poll_fn(|context| {
        if yielded {
            return Poll::Ready(());
        }
        yielded = true;
        context.waker().wake_by_ref();
        Poll::Pending
    })
    .await;
}

/// Delays a tool's end.
type Hold = Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>;

/// A tool that logs `<name>` when it starts and `<name>:done` when it ends; `hold` delays the end.
fn logged_tool(name: &str, log: &Log, keys: Option<Log>, hold: Option<Hold>) -> TestTool {
    let (log, label) = (Arc::clone(log), name.to_owned());
    let mut made = tool(name, move |_, ctx: ToolContext| {
        let (log, label, keys, hold) = (log.clone(), label.clone(), keys.clone(), hold.clone());
        async move {
            push(&log, &label);
            if let Some(keys) = &keys {
                push(keys, &ctx.idempotency_key);
            }
            if let Some(hold) = hold {
                hold().await;
            }
            push(&log, &format!("{label}:done"));
            Ok(ToolOutput::Value(json!(format!("{label} done"))))
        }
        .boxed()
    });
    made.effect = Effect::Write;
    made
}

/// A scripted model that appends `model` to the log at each model call.
struct LoggedModel {
    inner: ScriptedModel,
    log: Log,
}

impl ModelPort for LoggedModel {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        push(&self.log, "model");
        self.inner.stream(request)
    }
}

fn lookup_and_publish() -> Vec<ModelStreamPart> {
    tool_turn(&[("c1", "lookup", "{}"), ("c2", "publish", "{}")])
}

#[derive(Default)]
struct Publish {
    idempotent: bool,
    asked: Option<Log>,
    keys: Option<Log>,
}

/// An agent over `lookup` (read) and `publish` (write), whose model logs `model`.
struct Publisher {
    log: Log,
    model: Arc<LoggedModel>,
    agent: Agent,
}

fn publisher(turns: Turns, options: Publish) -> Publisher {
    let log: Log = Arc::default();
    let model = Arc::new(LoggedModel { inner: ScriptedModel::new(turns), log: log.clone() });
    let mut lookup = logged_tool("lookup", &log, None, None);
    lookup.effect = Effect::Read;
    let mut publish = logged_tool("publish", &log, options.keys, None);
    publish.idempotent = options.idempotent;
    let asked = options.asked;
    publish.approval = Some(Box::new(move |_, _| {
        if let Some(asked) = &asked {
            push(asked, "publish");
        }
        false
    }));
    let mut agent_options = settings::<()>("publisher");
    agent_options.tools = vec![lookup.arc(), publish.arc()];
    let agent = define_agent(model.clone(), Budget::new(4), agent_options).expect("a valid agent");
    Publisher { log, model, agent }
}

fn durable(port: &Arc<SavePortDouble>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(port.clone());
    options
}

fn saves(port: &SavePortDouble) -> Vec<(Save, usize)> {
    port.saves.lock().expect("unpoisoned").clone()
}

fn checkpoint(port: &SavePortDouble, at: &str) -> SerializedRunState {
    saves(port)
        .into_iter()
        .find_map(|(save, _)| match save {
            Save::Checkpoint { point, state } if json!(point) == at => Some(state),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no {at} checkpoint"))
}

/// The reply checkpoint of an uncrashed durable run whose reply calls lookup and publish.
fn reply_checkpoint() -> (SerializedRunState, String) {
    let original = publisher(vec![lookup_and_publish(), text(&["Published."])], Publish::default());
    let port = Arc::new(save_port());
    block_on(port.collect(original.agent.run("Publish it.", durable(&port)).expect("starts")));
    let state = checkpoint(&port, "reply");
    let key = format!("{}:1:1", state.run_id);
    (state, key)
}

fn tool_message_of(request: Option<&ModelRequest>) -> String {
    let messages: Vec<&Message> = request
        .map(|request| {
            request
                .messages
                .iter()
                .filter(|message| matches!(message, Message::Tool { .. }))
                .collect()
        })
        .unwrap_or_default();
    serde_json::to_string(&messages).expect("JSON")
}

fn interrupts_of(events: &[AgentEvent]) -> Vec<(lugos_core::ApprovalRequest, SerializedRunState)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((request.clone(), *state.clone())),
            _ => None,
        })
        .collect()
}

fn last(events: &[AgentEvent]) -> Value {
    json!(events.last().expect("an event"))
}

fn approved() -> ApprovalAnswer {
    ApprovalAnswer::Approved { input: None, content: None }
}

/// FR-IK3: given a durable run, maxParallelTools: 2, whose reply calls publish and archive (both
/// write) and lookup (read), with the save port double, when it runs, then for each write call: a
/// begin save { key } precedes its execute, and a settle save with its outcome precedes its
/// tool.result event; lookup gets neither; at most two executes overlap
#[test]
fn write_calls_are_journaled_around_their_execute() {
    let log: Log = Arc::default();
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (now, top) = (Arc::clone(&running), Arc::clone(&most));
    let hold: Hold = Arc::new(move || {
        let (now, top) = (Arc::clone(&now), Arc::clone(&top));
        async move {
            top.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            for _ in 0..50 {
                tick().await;
            }
            now.fetch_sub(1, Ordering::SeqCst);
        }
        .boxed()
    });
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "publish", "{}"), ("c2", "archive", "{}"), ("c3", "lookup", "{}")]),
        text(&["Done."]),
    ]));
    let mut lookup = logged_tool("lookup", &log, None, Some(hold.clone()));
    lookup.effect = Effect::Read;
    let mut options = settings::<()>("publisher");
    options.tools = vec![
        logged_tool("publish", &log, None, Some(hold.clone())).arc(),
        logged_tool("archive", &log, None, Some(hold)).arc(),
        lookup.arc(),
    ];
    options.max_parallel_tools = 2;
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let port = Arc::new(save_port().logging(log.clone()));
    let events =
        block_on(port.collect(agent.run("Publish and archive.", durable(&port)).expect("starts")));
    assert_eq!(
        (&last(&events)["type"], &last(&events)["stopReason"]),
        (&json!("run.finished"), &json!("end"))
    );

    let entries = logged(&log);
    let at = |entry: &str| entries.iter().position(|each| each == entry);
    for (name, key) in [("publish", "id-1:1:0"), ("archive", "id-1:1:1")] {
        let begin = at(&format!("save:begin:{key}")).expect("a begin save");
        assert!(begin < at(name).expect("an execute"));
        assert!(at(&format!("save:settle:{key}")) > at(&format!("{name}:done")));
        let saves = saves(&port);
        let begun = saves.iter().find_map(|(save, _)| match save {
            Save::Begin { entry } if entry.key == key => Some(entry.clone()),
            _ => None,
        });
        assert_eq!(begun, Some(JournalEntry { key: key.to_owned(), attempt: None, outcome: None }));
        let settled = saves.iter().find_map(|(save, yielded)| match save {
            Save::Settle { entry } if entry.key == key => Some((entry.clone(), *yielded)),
            _ => None,
        });
        let (entry, yielded) = settled.expect("a settle save");
        let returned =
            SettledOutcome::Returned { value: json!(format!("{name} done")), usage: None };
        assert_eq!(
            entry,
            JournalEntry { key: key.to_owned(), attempt: None, outcome: Some(returned) }
        );
        let result = events
            .iter()
            .position(
                |event| matches!(event, AgentEvent::ToolResult { result } if result.name == name),
            )
            .expect("a tool.result");
        assert!(yielded <= result);
    }
    assert!(!entries.iter().any(|entry| entry.contains("id-1:1:2")));
    assert_eq!(entries.iter().filter(|entry| entry.starts_with("save:begin")).count(), 2);
    assert!(most.load(Ordering::SeqCst) <= 2);
    assert!(most.load(Ordering::SeqCst) > 1);
}

/// journals an external tool call that is not idempotent like a write call: a begin save precedes
/// its execute, a settle save follows it, and a begun entry recovers as an unknown outcome
/// (Regression: M5 judge finding C19, 52eb82d)
#[test]
fn an_external_call_is_journaled() {
    let notifier = |turns: Turns, log: &Log| {
        let mut notify = logged_tool("notify", log, None, None);
        notify.effect = Effect::External;
        let mut options = settings::<()>("notifier");
        options.tools = vec![notify.arc()];
        let model = Arc::new(ScriptedModel::new(turns));
        define_agent(model, Budget::new(2), options).expect("a valid agent")
    };
    let log: Log = Arc::default();
    let port = Arc::new(save_port().logging(log.clone()));
    let turns = vec![tool_turn(&[("c1", "notify", "{}")]), text(&["Sent."])];
    let first = notifier(turns, &log).run("Notify.", durable(&port)).expect("starts");
    let events = block_on(port.collect(first));
    assert_eq!(last(&events)["stopReason"], "end");
    let key = "id-1:1:0";
    let entries: Vec<String> = logged(&log)
        .into_iter()
        .filter(|entry| entry.starts_with("notify") || entry.ends_with(key))
        .collect();
    assert_eq!(
        entries,
        [
            format!("save:begin:{key}"),
            "notify".to_owned(),
            "notify:done".to_owned(),
            format!("save:settle:{key}")
        ]
    );

    let reply = checkpoint(&port, "reply");
    let recovered_log: Log = Arc::default();
    let begun = JournalEntry { key: key.to_owned(), attempt: None, outcome: None };
    let recovered_port = Arc::new(save_port().with_journal(vec![begun]));
    let recovered = notifier(vec![], &recovered_log)
        .resume(&reply, Approvals::new(), durable(&recovered_port))
        .expect("resumes");
    let recovered = block_on(recovered_port.collect(recovered));
    let requests: Vec<Value> =
        interrupts_of(&recovered).iter().map(|(request, _)| json!(request)).collect();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0]["outcomeUnknown"], json!({ "key": key }));
    assert_eq!(requests[0]["effect"], "external");
    assert_eq!(
        (&requests[0]["call"]["callId"], &requests[0]["call"]["name"]),
        (&json!("c1"), &json!("notify"))
    );
    assert!(logged(&recovered_log).is_empty());

    // The code fixture's scenario (FR-LANG21): both runs, then the last run's result.
    let fresh =
        notifier(vec![tool_turn(&[("c1", "notify", "{}")]), text(&["Sent."])], &Log::default());
    let port = Arc::new(save_port());
    let mut all = block_on(port.collect(fresh.run("Notify.", durable(&port)).expect("starts")));
    let reply = checkpoint(&port, "reply");
    let journal =
        vec![JournalEntry { key: format!("{}:1:0", reply.run_id), attempt: None, outcome: None }];
    let recovered = Arc::new(save_port().with_journal(journal));
    let mut run = notifier(vec![], &Log::default())
        .resume(&reply, Approvals::new(), durable(&recovered))
        .expect("resumes");
    let resumed = block_on(recovered.collect(&mut run));
    let result = block_on(run.result());
    all.extend(resumed);
    let mut lines: Vec<Value> = all.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    assert_eq!(lines, fixture("recovery/begun-external-call"));
}

fn fixture(name: &str) -> Vec<Value> {
    let path =
        format!("{}/../../conformance/fixtures/events/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-IK4: given a checkpoint at saved.point: 'reply' whose reply calls lookup and publish, with
/// durable.journal holding publish's entry with a returned outcome V; the same with a coded
/// outcome, when each is resumed, then publish's needsApproval and execute are not called and no
/// begin is saved for it; the model's next request holds V (then the coded error) as publish's
/// result; lookup executes once; the run ends end
#[test]
fn a_settled_entry_is_replayed() {
    let (state, key) = reply_checkpoint();
    let outcomes = [
        (
            SettledOutcome::Returned { value: json!({ "published": "V" }), usage: None },
            json!({ "published": "V" }),
        ),
        (
            SettledOutcome::Coded {
                code: ToolErrorCode::ToolFailed,
                message: "The site refused it.".to_owned(),
                usage: None,
            },
            json!({ "code": "tool_failed", "message": "The site refused it." }),
        ),
    ];
    for (outcome, sent) in outcomes {
        let asked: Log = Arc::default();
        let resumed = publisher(
            vec![text(&["Published."])],
            Publish { asked: Some(asked.clone()), ..Publish::default() },
        );
        let entry = JournalEntry { key: key.clone(), attempt: None, outcome: Some(outcome) };
        let port = Arc::new(save_port().logging(resumed.log.clone()).with_journal(vec![entry]));
        let run = resumed.agent.resume(&state, Approvals::new(), durable(&port)).expect("resumes");
        let events = block_on(port.collect(run));
        assert!(logged(&asked).is_empty());
        let log = logged(&resumed.log);
        assert!(!log.iter().any(|entry| entry == "publish"));
        assert!(!log.iter().any(|entry| entry.starts_with("save:begin")));
        assert_eq!(log.iter().filter(|entry| *entry == "lookup").count(), 1);
        let requests = resumed.model.inner.sent();
        assert!(tool_message_of(requests.first()).contains(&sent.to_string()));
        assert_eq!(last(&events)["stopReason"], "end");
    }
}

/// FR-IK5: given the checkpoint of FR-IK4 with publish's entry without outcome; the same where
/// publish declares idempotent: true, when they are resumed, then the first ends interrupted with
/// one request whose outcomeUnknown.key is the entry's key, whose effect is write and whose call is
/// publish's; execute did not run. Resumed approved (after a JSON round trip), publish executes
/// once with the same key, its begin carrying attempt equal to the request's requestId; resumed
/// denied with a reason, the model receives the tool error tool_outcome_unknown with that reason
/// and execute never runs; resumed approved with an input, run throws LugosConfigError. The
/// idempotent variant never interrupts and executes once with the same key
#[test]
fn a_begun_entry_is_an_unknown_outcome() {
    let (state, key) = reply_checkpoint();
    let journal = vec![JournalEntry { key: key.clone(), attempt: None, outcome: None }];
    let first = publisher(vec![], Publish::default());
    let port = Arc::new(save_port().with_journal(journal.clone()));
    let run = first.agent.resume(&state, Approvals::new(), durable(&port)).expect("resumes");
    let events = block_on(port.collect(run));
    let asked = interrupts_of(&events);
    assert_eq!(asked.len(), 1);
    let (request, unknown_state) = &asked[0];
    let request_json = json!(request);
    assert_eq!(request_json["outcomeUnknown"], json!({ "key": key }));
    assert_eq!(request_json["effect"], "write");
    assert_eq!(request_json["call"], json!({ "callId": "c2", "name": "publish", "input": "{}" }));
    assert!(!logged(&first.log).iter().any(|entry| entry == "publish"));
    assert_eq!(last(&events), json!({ "type": "run.finished", "stopReason": "interrupted" }));
    let round_trip = serde_json::to_string(unknown_state).expect("JSON");
    let interrupted: SerializedRunState = serde_json::from_str(&round_trip).expect("a state");
    let request_id = request.request_id.clone();

    let keys: Log = Arc::default();
    let approved_run = publisher(
        vec![text(&["Published."])],
        Publish { keys: Some(keys.clone()), ..Publish::default() },
    );
    let approved_port = Arc::new(save_port().with_journal(journal.clone()));
    let mut approvals = Approvals::new();
    approvals.insert(request_id.clone(), approved());
    let run = approved_run
        .agent
        .resume(&interrupted, approvals, durable(&approved_port))
        .expect("resumes");
    let done = block_on(approved_port.collect(run));
    assert_eq!(last(&done)["stopReason"], "end");
    assert_eq!(logged(&keys), [key.clone()]);
    let begin = saves(&approved_port).into_iter().find_map(|(save, _)| match save {
        Save::Begin { entry } => Some(entry),
        _ => None,
    });
    assert_eq!(
        begin,
        Some(JournalEntry { key: key.clone(), attempt: Some(request_id.clone()), outcome: None })
    );

    let denied = publisher(vec![text(&["Not published."])], Publish::default());
    let denied_port = Arc::new(save_port().with_journal(journal.clone()));
    let reason = "Check the site first.";
    let mut approvals = Approvals::new();
    approvals.insert(
        request_id.clone(),
        ApprovalAnswer::Denied { reason: Some(reason.to_owned()), action: None },
    );
    let run = denied.agent.resume(&interrupted, approvals, durable(&denied_port)).expect("resumes");
    block_on(denied_port.collect(run));
    assert!(!logged(&denied.log).iter().any(|entry| entry == "publish"));
    let sent = json!({ "code": "tool_outcome_unknown", "message": reason }).to_string();
    assert!(tool_message_of(denied.model.inner.sent().first()).contains(&sent));

    let edited = publisher(vec![], Publish::default());
    let mut approvals = Approvals::new();
    approvals.insert(
        request_id.clone(),
        ApprovalAnswer::Approved { input: Some(json!({ "id": "other" })), content: None },
    );
    let port = Arc::new(save_port().with_journal(journal.clone()));
    let refused = edited.agent.resume(&interrupted, approvals, durable(&port));
    assert_eq!(refused.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));

    let idempotent_keys: Log = Arc::default();
    let idempotent = publisher(
        vec![text(&["Published."])],
        Publish { idempotent: true, keys: Some(idempotent_keys.clone()), ..Publish::default() },
    );
    let idempotent_port = Arc::new(save_port().with_journal(journal));
    let run = idempotent
        .agent
        .resume(&state, Approvals::new(), durable(&idempotent_port))
        .expect("resumes");
    let again = block_on(idempotent_port.collect(run));
    assert!(interrupts_of(&again).is_empty());
    assert_eq!(last(&again)["stopReason"], "end");
    assert_eq!(logged(&idempotent_keys), [key]);
}

/// FR-IK6: given the approved resume of FR-IK5, whose save port stops answering after publish's
/// begin (the process dies during the approved retry); a recovery from the same state and answers,
/// with durable.journal holding that begin entry stamped with the approval's requestId, when the
/// recovery runs, then it ends interrupted with a new unknown-outcome request (another requestId)
/// for the same key; publish.execute has run twice in total (the original and the approved retry)
/// and not a third time
#[test]
fn a_retry_that_died_is_unknown_again() {
    let keys: Log = Arc::default();
    let original = publisher(
        vec![lookup_and_publish(), text(&["Published."])],
        Publish { keys: Some(keys.clone()), ..Publish::default() },
    );
    let original_port = Arc::new(save_port());
    block_on(
        original_port
            .collect(original.agent.run("Publish it.", durable(&original_port)).expect("starts")),
    );
    let reply = checkpoint(&original_port, "reply");
    let key = format!("{}:1:1", reply.run_id);
    assert_eq!(logged(&keys), [key.clone()]);

    let recovered = publisher(vec![], Publish { keys: Some(keys.clone()), ..Publish::default() });
    let begun = JournalEntry { key: key.clone(), attempt: None, outcome: None };
    let port = Arc::new(save_port().with_journal(vec![begun.clone()]));
    let run = recovered.agent.resume(&reply, Approvals::new(), durable(&port)).expect("resumes");
    let asked = interrupts_of(&block_on(port.collect(run)));
    let (request, asked_state) = asked.first().cloned().expect("an unknown-outcome request");
    let request_id = request.request_id.clone();
    let mut approvals = Approvals::new();
    approvals.insert(request_id.clone(), approved());

    let dying = publisher(
        vec![text(&["Published."])],
        Publish { keys: Some(keys.clone()), ..Publish::default() },
    );
    let (died, dead) = oneshot::channel::<()>();
    let died = Mutex::new(Some(died));
    let begun_flag = Mutex::new(false);
    let dying_port =
        Arc::new(save_port().with_journal(vec![begun.clone()]).answering(move |save, _| {
            let mut begun = begun_flag.lock().expect("unpoisoned");
            if !*begun {
                *begun = matches!(save, Save::Begin { .. });
                return SaveAnswer::Ok;
            }
            if let Some(died) = died.lock().expect("unpoisoned").take() {
                died.send(()).ok();
            }
            SaveAnswer::Never
        }));
    // The process dies: its run is abandoned, never resumed or returned.
    let run =
        dying.agent.resume(&asked_state, approvals.clone(), durable(&dying_port)).expect("resumes");
    let abandoned = block_on(async {
        match future::select(dying_port.collect(run).boxed(), dead).await {
            Either::Left(_) => false,
            Either::Right(_) => true,
        }
    });
    assert!(abandoned);
    assert_eq!(logged(&keys), [key.clone(), key.clone()]);
    assert_eq!(
        saves(&dying_port).last().map(|(save, _)| support::save_port::point(save)),
        Some("settle".to_owned())
    );

    let recovery = publisher(vec![], Publish { keys: Some(keys.clone()), ..Publish::default() });
    let stamped =
        JournalEntry { key: key.clone(), attempt: Some(request_id.clone()), outcome: None };
    let recovery_port = Arc::new(save_port().with_journal(vec![stamped]));
    let run =
        recovery.agent.resume(&asked_state, approvals, durable(&recovery_port)).expect("resumes");
    let events = block_on(recovery_port.collect(run));
    let again = interrupts_of(&events);
    assert_eq!(last(&events), json!({ "type": "run.finished", "stopReason": "interrupted" }));
    let (request, _) = again.first().expect("a new request");
    assert_eq!(json!(request.outcome_unknown), json!({ "key": key }));
    assert_ne!(request.request_id, request_id);
    assert_eq!(logged(&keys), [key.clone(), key]);
}

/// FR-KP2: given a checkpoint at saved.point: 'model' with step 1 and worst case W; the same with
/// maxOutputTokens equal to W's output tokens, when each is resumed, then the first emits, after
/// run.started and before any model call, a usage event equal to W marked estimated; its next
/// step.started is step 1 again; RunResult.usage is W plus the later replies' usage, marked
/// estimated. The second ends with budget and makes no model call
#[test]
fn a_model_checkpoint_charges_its_worst_case() {
    for max_output_tokens in [None, Some(100)] {
        let mut budget = Budget::new(2);
        budget.max_output_tokens = max_output_tokens;
        let build = |turns: Turns| {
            let model = Arc::new(ScriptedModel::new(turns));
            let agent =
                define_agent(model.clone(), budget, settings::<()>("writer")).expect("valid");
            (model, agent)
        };
        let (original_model, original) = build(vec![text(&["Draft."])]);
        let port = Arc::new(save_port());
        block_on(port.collect(original.run("Write it.", durable(&port)).expect("starts")));
        let saved = checkpoint(&port, "model");
        assert_eq!(saved.step, 1);
        let request = original_model.sent().into_iter().next().expect("a model call");
        let worst = Usage {
            input_tokens: request_byte_length(&request),
            output_tokens: request.max_output_tokens.unwrap_or(0),
            ..Usage::default()
        };

        let (resumed_model, resumed) = build(vec![text_turn(&["Draft."], 12, 4)]);
        let resumed_port = Arc::new(save_port());
        let mut handle =
            resumed.resume(&saved, Approvals::new(), durable(&resumed_port)).expect("resumes");
        let events = block_on(resumed_port.collect(&mut handle));
        if max_output_tokens.is_none() {
            let first: Vec<Value> = events.iter().take(3).map(|event| json!(event)).collect();
            assert_eq!(
                first,
                [
                    json!({ "type": "run.started", "runId": saved.run_id, "agent": "writer", "model": "test:scripted" }),
                    json!({ "type": "usage", "usage": Usage { estimated: true, ..worst } }),
                    json!({ "type": "step.started", "step": 1 }),
                ]
            );
            assert_eq!(resumed_model.sent().len(), 1);
            let result = block_on(handle.result());
            assert_eq!(result.stop_reason, Some(StopReason::End));
            assert_eq!(
                result.usage,
                Usage {
                    input_tokens: worst.input_tokens + 12,
                    output_tokens: worst.output_tokens + 4,
                    estimated: true,
                    ..Usage::default()
                }
            );
        } else {
            assert_eq!(Some(worst.output_tokens), max_output_tokens);
            assert_eq!(last(&events), json!({ "type": "run.finished", "stopReason": "budget" }));
            assert!(resumed_model.sent().is_empty());
        }
    }
}

/// recovers a conversation run from its created checkpoint by loading its history before the
/// first model call (Regression: M5 judge finding C46, 52eb82d)
#[test]
fn a_created_checkpoint_loads_the_conversation() {
    let prior = ConversationExchange {
        run_id: "r0".to_owned(),
        input: "Earlier?".to_owned(),
        output: json!("Earlier."),
    };
    let build = || {
        let model = Arc::new(ScriptedModel::new(vec![text(&["Now."])]));
        let store = Arc::new(StoreDouble::default());
        store.exchanges.lock().expect("unpoisoned").insert("t".to_owned(), vec![prior.clone()]);
        let agent =
            define_agent(model.clone(), Budget::new(1), settings::<()>("chatter")).expect("valid");
        (model, store, agent)
    };
    let (original_model, original_store, original) = build();
    let port = Arc::new(save_port());
    let mut options = durable(&port);
    options.conversation = Some(Conversation::new(original_store, Some("t".to_owned())));
    block_on(port.collect(original.run("Now?", options).expect("starts")));
    let created = checkpoint(&port, "created");

    let (model, store, recovered) = build();
    let recovered_port = Arc::new(save_port());
    let mut options = durable(&recovered_port);
    options.conversation = Some(Conversation::new(store.clone(), None));
    let run = recovered.resume(&created, Approvals::new(), options).expect("resumes");
    let events = block_on(recovered_port.collect(run));
    assert_eq!(last(&events)["stopReason"], "end");
    assert_eq!(store.calls().first(), Some(&StoreCall::Load { id: "t".to_owned(), last: 10 }));
    let sent = model.sent();
    assert!(serde_json::to_string(&sent[0].messages).expect("JSON").contains("Earlier?"));
    assert_eq!(sent[0].messages, original_model.sent()[0].messages);
}

/// FR-KP3: given reply checkpoints of: a text reply with streamText: 'held'; the same with live
/// text; a JSON reply of an agent with an output schema; an endOn reply calling the end tool; each
/// run uncrashed for comparison, when each is resumed, then no model call is made. The held run
/// emits the held text.delta once and the live run emits none, both ending end with the text; the
/// JSON run checks the output again and ends with the uncrashed output; the endOn run runs the end
/// tool and ends with its value; each appends one exchange
#[test]
fn a_reply_checkpoint_resumes_without_a_model_call() {
    let checks: Arc<Mutex<Vec<Value>>> = Arc::default();
    let kinds = ["held", "live", "json", "endOn"];
    for name in kinds {
        let turn = match name {
            "json" => text(&["{\"answer\":", "42}"]),
            "endOn" => tool_turn(&[("c1", "answer", "{\"n\":1}")]),
            _ => text(&["Kept ", "text."]),
        };
        let make = |turns: Turns| {
            let model = Arc::new(ScriptedModel::new(turns));
            let mut options: AgentOptions = settings("replier");
            match name {
                "held" => options.stream_text = Some(StreamText::Held),
                "json" => {
                    let seen = Arc::clone(&checks);
                    options.output = Some(OutputSchema::new(
                        object(json!({ "type": "object" })),
                        move |value| {
                            seen.lock().expect("unpoisoned").push(value.clone());
                            Ok(value)
                        },
                    ));
                }
                "endOn" => {
                    let mut answer = tool("answer", |input, _: ToolContext| {
                        future::ready(Ok(ToolOutput::Value(json!({ "answered": input })))).boxed()
                    });
                    answer.spec.description = "Gives the answer.".to_owned();
                    options.tools = vec![answer.arc()];
                    options.end_on = Some("answer".to_owned());
                }
                _ => {}
            }
            let agent =
                define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");
            (model, Arc::new(StoreDouble::default()), agent)
        };
        let (_, original_store, original) = make(vec![turn]);
        let port = Arc::new(save_port());
        let mut options = durable(&port);
        options.conversation = Some(Conversation::new(original_store, Some("t".to_owned())));
        let uncrashed = block_on(port.collect(original.run("Answer.", options).expect("starts")));
        let saved = checkpoint(&port, "reply");

        let (model, store, resumed) = make(vec![]);
        let resumed_port = Arc::new(save_port());
        checks.lock().expect("unpoisoned").clear();
        let mut options = durable(&resumed_port);
        options.conversation = Some(Conversation::new(store.clone(), None));
        let run = resumed.resume(&saved, Approvals::new(), options).expect("resumes");
        let events = block_on(resumed_port.collect(run));
        assert!(model.sent().is_empty(), "{name}");
        assert_eq!(events.last(), uncrashed.last(), "{name}");
        let deltas: Vec<Value> = events
            .iter()
            .filter(|event| matches!(event, AgentEvent::TextDelta { .. }))
            .map(|event| json!(event)["delta"].clone())
            .collect();
        if name == "held" {
            assert_eq!(deltas, [json!("Kept text.")], "{name}");
        }
        if name == "live" || name == "endOn" {
            assert!(deltas.is_empty(), "{name}");
        }
        if name == "json" {
            assert_eq!(*checks.lock().expect("unpoisoned"), [json!({ "answer": 42 })], "{name}");
        }
        if name == "endOn" {
            assert_eq!(last(&events)["output"], json!({ "answered": { "n": 1 } }), "{name}");
        }
        let methods: Vec<&str> = store
            .calls()
            .iter()
            .map(|call| match call {
                StoreCall::Load { .. } => "load",
                StoreCall::Append { .. } => "append",
            })
            .collect();
        assert_eq!(methods, ["append"], "{name}");
    }
}

/// FR-LS3: given a durable run with maxParallelTools: 2 whose reply calls publish, archive and send
/// (all write); the save port answers lost to archive's begin while publish executes, when it runs,
/// then send never executes; publish's execution settles but no settle save is made for it; there
/// is no save after the lost one; the run ends with run.error lease_lost
#[test]
fn a_lost_begin_ends_the_run_while_a_call_runs() {
    let log: Log = Arc::default();
    let (release, released) = oneshot::channel::<()>();
    let released = Arc::new(Mutex::new(Some(released)));
    let (started, has_started) = oneshot::channel::<()>();
    let started = Arc::new(Mutex::new(Some(started)));
    let hold: Hold = Arc::new(move || {
        if let Some(started) = started.lock().expect("unpoisoned").take() {
            started.send(()).ok();
        }
        let released = released.lock().expect("unpoisoned").take();
        async move {
            if let Some(released) = released {
                released.await.ok();
            }
        }
        .boxed()
    });
    let model = Arc::new(ScriptedModel::new(vec![tool_turn(&[
        ("c1", "publish", "{}"),
        ("c2", "archive", "{}"),
        ("c3", "send", "{}"),
    ])]));
    let mut options = settings::<()>("publisher");
    options.tools = vec![
        logged_tool("publish", &log, None, Some(hold)).arc(),
        logged_tool("archive", &log, None, None).arc(),
        logged_tool("send", &log, None, None).arc(),
    ];
    options.max_parallel_tools = 2;
    let agent = define_agent(model, Budget::new(2), options).expect("a valid agent");
    let port = Arc::new(save_port().logging(log.clone()).answering(|save, _| match save {
        Save::Begin { entry } if entry.key == "id-1:1:1" => SaveAnswer::Lost,
        _ => SaveAnswer::Ok,
    }));
    let mut run: RunHandle = agent.run("Publish everything.", durable(&port)).expect("starts");
    // The run ends while publish still runs; publish settles only afterwards, in the residual
    // future (a Rust future starts when polled: the begun call had not been polled yet).
    let events = block_on(port.collect(&mut run));
    let last = last(&events);
    assert_eq!(
        (&last["type"], &last["error"]["code"]),
        (&json!("run.error"), &json!("lease_lost"))
    );
    release.send(()).ok();
    block_on(run.residual());
    assert!(block_on(has_started).is_ok());
    let entries = logged(&log);
    assert!(entries.iter().any(|entry| entry == "publish:done"));
    assert!(!entries.iter().any(|entry| entry == "send" || entry == "archive"));
    assert!(!entries.iter().any(|entry| entry.starts_with("save:settle")));
    let saves: Vec<&String> = entries.iter().filter(|entry| entry.starts_with("save:")).collect();
    assert_eq!(saves.last().map(|entry| entry.as_str()), Some("save:begin:id-1:1:1"));
}
