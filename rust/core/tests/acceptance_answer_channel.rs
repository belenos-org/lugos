// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/answer-channel.test.ts
//!
//! The answer channel (ADR 0007, section 1): tool choice, the end tool and tool-only mode.

mod support;

use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, ApprovalAnswer, Approvals, AssistantPart, Budget, Decision,
    ErrorCode, LugosError, Message, Middleware, ModelRequest, ModelStreamPart, NamedTool,
    OutputSchema, RunHandle, RunOptions, RunResult, SerializedRunState, StopReason, StreamText,
    ToolChoice, ToolOutput, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, object, settings, text, tool, tool_turn};

type Turns = Vec<Vec<ModelStreamPart>>;
type Gate = Arc<Mutex<Option<oneshot::Receiver<()>>>>;
type Opener = Arc<Mutex<Option<oneshot::Sender<()>>>>;
type Ran = Arc<Mutex<Vec<String>>>;

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on((&mut run).collect::<Vec<_>>());
    (events, block_on(run.result()))
}

fn card(value: &Value) -> Result<Value, Vec<String>> {
    match value["text"].as_str() {
        Some(text) => Ok(json!({ "text": text })),
        None => Err(vec!["text must be a string".to_owned()]),
    }
}

/// The options of `answering`, as the reference's `Options`.
#[derive(Default)]
struct Options {
    tool_choice: Option<ToolChoice>,
    stream_text: Option<StreamText>,
    middleware: Vec<Middleware>,
    /// Without an end tool: the run ends with text.
    text_mode: bool,
    max_steps: Option<u64>,
    answer_needs_approval: Option<fn(&Value) -> bool>,
    /// `answer:first` waits for this gate, which `answer:second` opens.
    gated: Option<(Gate, Opener)>,
}

/// The tools of the answer channel: `search`, `answer` (which may need approval) and `publish`.
fn toolbox(options: &Options) -> (Ran, Vec<Arc<dyn lugos_core::Tool>>) {
    let ran: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = Arc::clone(&ran);
    let mut search = tool::<(), _>("search", move |_, _| {
        log.lock().expect("unpoisoned").push("search".to_owned());
        future::ready(Ok(ToolOutput::Value(json!({ "passages": ["p1"] })))).boxed()
    });
    search.spec.description = "Searches.".to_owned();
    let log = Arc::clone(&ran);
    let gated = options.gated.clone();
    let mut answer = tool::<(), _>("answer", move |input: Value, _| {
        let text = input["text"].as_str().unwrap_or_default().to_owned();
        log.lock().expect("unpoisoned").push(format!("answer:{text}"));
        let gated = gated.clone();
        let wait: BoxFuture<'static, ()> = match (&gated, text.as_str()) {
            (Some((gate, _)), "first") => {
                let gate = gate.lock().expect("unpoisoned").take();
                async move {
                    if let Some(gate) = gate {
                        gate.await.ok();
                    }
                }
                .boxed()
            }
            (Some((_, opener)), "second") => {
                if let Some(opener) = opener.lock().expect("unpoisoned").take() {
                    opener.send(()).ok();
                }
                future::ready(()).boxed()
            }
            _ => future::ready(()).boxed(),
        };
        async move {
            wait.await;
            Ok(ToolOutput::Value(json!({ "card": text })))
        }
        .boxed()
    });
    answer.spec.description = "Answers with a card.".to_owned();
    answer.spec.input_schema =
        object(json!({ "type": "object", "properties": { "text": { "type": "string" } } }));
    answer.validate = Some(Box::new(|value: Value| card(&value)));
    if let Some(needs) = options.answer_needs_approval {
        answer.approval = Some(Box::new(move |input, _| needs(input)));
    }
    let log = Arc::clone(&ran);
    let mut publish = tool::<(), _>("publish", move |_, _| {
        log.lock().expect("unpoisoned").push("publish".to_owned());
        future::ready(Ok(ToolOutput::Value(json!("published")))).boxed()
    });
    publish.spec.description = "Publishes.".to_owned();
    publish.effect = lugos_core::Effect::External;
    publish.needs_approval = true;
    (ran, vec![search.arc(), answer.arc(), publish.arc()])
}

struct Answering {
    agent: lugos_core::Agent,
    model: Arc<ScriptedModel>,
    ran: Arc<Mutex<Vec<String>>>,
}

/// An agent over a scripted model; `end_on: "answer"` unless the options say otherwise.
fn answering(turns: Turns, options: Options) -> Answering {
    let model = Arc::new(ScriptedModel::new(turns));
    let (ran, tools) = toolbox(&options);
    let mut agent_options: AgentOptions = settings("reader");
    agent_options.tools = tools;
    agent_options.tool_choice = options.tool_choice;
    agent_options.stream_text = options.stream_text;
    agent_options.middleware = options.middleware;
    if !options.text_mode {
        agent_options.end_on = Some("answer".to_owned());
    }
    let budget = Budget::new(options.max_steps.unwrap_or(4));
    let agent = define_agent(model.clone(), budget, agent_options).expect("a valid agent");
    Answering { agent, model, ran }
}

fn call<'a>(call_id: &'a str, name: &'a str, input: &'a str) -> (&'a str, &'a str, &'a str) {
    (call_id, name, input)
}

fn with_text(text: &str, turn: Vec<ModelStreamPart>) -> Vec<ModelStreamPart> {
    let mut parts = vec![ModelStreamPart::TextDelta { delta: text.to_owned() }];
    parts.extend(turn);
    parts
}

fn search_turn() -> Vec<ModelStreamPart> {
    with_text("Let me look.", tool_turn(&[call("c1", "search", "{}")]))
}

fn answer_turn(text: &str, call_id: &str) -> Vec<ModelStreamPart> {
    let input = json!({ "text": text }).to_string();
    with_text("Here it is.", tool_turn(&[call(call_id, "answer", &input)]))
}

fn deltas(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events.iter().filter(|event| matches!(event, AgentEvent::TextDelta { .. })).cloned().collect()
}

fn ends(events: &[AgentEvent]) -> Vec<Value> {
    events
        .iter()
        .filter(|event| {
            matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
        })
        .map(|event| json!(event))
        .collect()
}

fn tool_results_of(request: Option<&ModelRequest>) -> String {
    json!(request.and_then(|request| request.messages.last())).to_string()
}

fn run_result(agent: &lugos_core::Agent, input: &str) -> RunResult {
    block_on(agent.run(input, RunOptions::default()).expect("the run starts").result())
}

fn round_trip(state: Option<SerializedRunState>) -> SerializedRunState {
    serde_json::from_value(json!(state.expect("an interrupted run carries its state")))
        .expect("a state round-trips")
}

/// FR-TC1: given an agent with a search and an answer tool without toolChoice, with endOn:
/// 'answer' and no toolChoice, with endOn and toolChoice: 'auto', and with endOn and a named choice
/// of answer, when each runs a script that calls search then answer, then every ModelRequest has
/// toolChoice 'auto', 'required', 'auto' and the named choice respectively
#[test]
fn tool_choice_of_each_request() {
    let named = ToolChoice::Tool(NamedTool { name: "answer".to_owned() });
    let script = || vec![search_turn(), answer_turn("done", "c2")];
    let mut text_script = script();
    text_script.push(text(&["Done."]));
    let cases = [
        (Options { text_mode: true, ..Options::default() }, ToolChoice::Auto, text_script),
        (Options::default(), ToolChoice::Required, script()),
        (
            Options { tool_choice: Some(ToolChoice::Auto), ..Options::default() },
            ToolChoice::Auto,
            script(),
        ),
        (Options { tool_choice: Some(named.clone()), ..Options::default() }, named, script()),
    ];
    for (options, expected, turns) in cases {
        let count = turns.len();
        let Answering { agent, model, .. } = answering(turns, options);
        let result = run_result(&agent, "What is lugos?");
        assert_eq!(result.stop_reason, Some(StopReason::End));
        assert_eq!(model.sent().len(), count);
        for request in model.sent() {
            assert_eq!(request.tool_choice, expected);
        }
    }
}

/// FR-TC2: given toolChoice: 'required' without endOn, a named choice without endOn, endOn with a
/// named choice of search, endOn naming an unknown tool, endOn with output, endOn with toolChoice:
/// 'none' and endOn with streamText: 'live', then endOn with streamText omitted and 'held', when
/// defineAgent is called, then the first seven throw LugosConfigError naming the offending option
/// with no model call, and the last two build and emit no text.delta
#[test]
fn answer_channel_configuration() {
    let model = Arc::new(ScriptedModel::new(vec![]));
    let base = || {
        let (_, tools) = toolbox(&Options::default());
        let mut options: AgentOptions = AgentOptions::default();
        options.name = "reader".to_owned();
        options.tools = tools;
        options
    };
    let named = |name: &str| Some(ToolChoice::Tool(NamedTool { name: name.to_owned() }));
    let end = || Some("answer".to_owned());
    let output =
        || Some(OutputSchema::new(object(json!({ "type": "object" })), |value| card(&value)));
    let with = |change: &dyn Fn(&mut AgentOptions)| {
        let mut options = base();
        change(&mut options);
        options
    };
    let refused: Vec<(&str, AgentOptions)> = vec![
        ("toolChoice", with(&|o| o.tool_choice = Some(ToolChoice::Required))),
        ("toolChoice", with(&|o| o.tool_choice = named("answer"))),
        ("toolChoice", with(&|o| (o.end_on, o.tool_choice) = (end(), named("search")))),
        ("endOn", with(&|o| o.end_on = Some("reply".to_owned()))),
        ("output", with(&|o| (o.end_on, o.output) = (end(), output()))),
        ("toolChoice", with(&|o| (o.end_on, o.tool_choice) = (end(), Some(ToolChoice::None)))),
        ("streamText", with(&|o| (o.end_on, o.stream_text) = (end(), Some(StreamText::Live)))),
    ];
    for (option, options) in refused {
        let error: LugosError =
            define_agent(model.clone(), Budget::new(2), options).err().expect("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(error.message.contains(option), "{option}: {}", error.message);
    }
    assert!(model.sent().is_empty());

    for stream_text in [None, Some(StreamText::Held)] {
        let Answering { agent, .. } = answering(
            vec![answer_turn("done", "c2")],
            Options { stream_text, ..Options::default() },
        );
        let (events, _) = drive(agent.run("Answer.", RunOptions::default()).expect("starts"));
        assert!(deltas(&events).is_empty());
        assert_eq!(
            json!(events.last()),
            json!({ "type": "run.finished", "stopReason": "end", "output": { "card": "done" } })
        );
    }
}

/// FR-TC3: given endOn: 'answer', search and an answer tool with an output schema, and variants
/// with maxSteps: 2, a double answer call, an answer edited on approval and a batch with a publish
/// needing approval resumed after a JSON round trip, when each runs, then each ends with end and
/// the answer tool's value as output, with no extra model call and no text.delta
#[test]
fn the_end_tool_ends_the_run() {
    let main = answering(vec![search_turn(), answer_turn("main", "c2")], Options::default());
    let (events, result) =
        drive(main.agent.run("What is lugos?", RunOptions::default()).expect("starts"));
    assert_eq!(main.model.sent().len(), 2);
    assert_eq!(
        ends(&events),
        [json!({ "type": "run.finished", "stopReason": "end", "output": { "card": "main" } })]
    );
    assert_eq!(result.output, Some(json!({ "card": "main" })));
    assert!(deltas(&events).is_empty());

    let short = answering(
        vec![search_turn(), answer_turn("last step", "c2")],
        Options { max_steps: Some(2), ..Options::default() },
    );
    let quick = run_result(&short.agent, "Quick.");
    assert_eq!(quick.stop_reason, Some(StopReason::End));
    assert_eq!(quick.output, Some(json!({ "card": "last step" })));

    let (doubled, twice_ran) = doubled_answer(|_| ());
    assert_eq!(*twice_ran.lock().expect("unpoisoned"), ["answer:first", "answer:second"]);
    assert_eq!(doubled.stop_reason, Some(StopReason::End));
    assert_eq!(doubled.output, Some(json!({ "card": "second" })));

    let edited = answering(
        vec![answer_turn("draft", "c1")],
        Options { answer_needs_approval: Some(|_| true), ..Options::default() },
    );
    let paused = run_result(&edited.agent, "Draft.");
    assert_eq!(paused.stop_reason, Some(StopReason::Interrupted));
    let state = paused.state.expect("an interrupted run carries its state");
    let approvals: Approvals = [(
        state.approvals[0].request_id.clone(),
        ApprovalAnswer::Approved { input: Some(json!({ "text": "final" })), content: None },
    )]
    .into();
    let resumed = block_on(
        edited.agent.resume(&state, approvals, RunOptions::default()).expect("resumes").result(),
    );
    assert_eq!(resumed.stop_reason, Some(StopReason::End));
    assert_eq!(resumed.output, Some(json!({ "card": "final" })));
    assert_eq!(edited.model.sent().len(), 1);

    let batch = answering(
        vec![tool_turn(&[
            call("c1", "answer", r#"{"text":"batched"}"#),
            call("c2", "publish", "{}"),
        ])],
        Options::default(),
    );
    let saved = round_trip(run_result(&batch.agent, "Publish.").state);
    assert_eq!(json!(saved.end_output), json!({ "value": { "card": "batched" } }));
    let publish_id = saved.approvals[0].request_id.clone();
    for answer in [
        ApprovalAnswer::Approved { input: None, content: None },
        ApprovalAnswer::Denied { reason: None, action: None },
    ] {
        let approvals: Approvals = [(publish_id.clone(), answer)].into();
        let (after, _) =
            drive(batch.agent.resume(&saved, approvals, RunOptions::default()).expect("resumes"));
        assert_eq!(
            ends(&after),
            [
                json!({ "type": "run.finished", "stopReason": "end", "output": { "card": "batched" } })
            ]
        );
        assert!(deltas(&after).is_empty());
    }
    assert_eq!(batch.model.sent().len(), 1);
    assert_eq!(*batch.ran.lock().expect("unpoisoned"), ["answer:batched", "publish"]);

    // The double answer is the code fixture's scenario (FR-LANG21).
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/answer-channel/double-answer.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    let mut lines = Vec::new();
    doubled_answer(|events| lines = events);
    assert_eq!(lines, expected);
}

/// The double answer: `answer:first` settles only after `answer:second`. `seen` gets the
/// scenario's canonical lines: its events then its result.
fn doubled_answer(seen: impl FnOnce(Vec<Value>)) -> (RunResult, Arc<Mutex<Vec<String>>>) {
    let (opener, gate) = oneshot::channel();
    let gated = (Arc::new(Mutex::new(Some(gate))), Arc::new(Mutex::new(Some(opener))));
    let twice = answering(
        vec![tool_turn(&[
            call("c1", "answer", r#"{"text":"first"}"#),
            call("c2", "answer", r#"{"text":"second"}"#),
        ])],
        Options { gated: Some(gated), ..Options::default() },
    );
    let (events, result) = drive(twice.agent.run("Twice.", RunOptions::default()).expect("starts"));
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    seen(lines);
    (result, twice.ran)
}

/// A middleware whose hook decides `first` on its first consultation, then proceeds.
fn once(before: bool, first: Decision) -> Middleware {
    let consulted = Arc::new(Mutex::new(0));
    let decide = move || {
        let mut count = consulted.lock().expect("unpoisoned");
        *count += 1;
        let decision = if *count == 1 { first.clone() } else { Decision::Proceed };
        future::ready(Ok(decision)).boxed()
    };
    let mut middleware = Middleware::default();
    if before {
        middleware.before_tool = Some(Arc::new(move |_, _| decide()));
    } else {
        middleware.after_tool = Some(Arc::new(move |_, _, _| decide()));
    }
    middleware
}

/// FR-TC4: given endOn: 'answer' with a first answer refused by its schema, denied by afterTool,
/// guided by afterTool or guided by beforeTool, and a later valid answer every hook lets through,
/// when they run, then the first result goes back to the model, no output is a feedback or a
/// reason, and each ends with end only after the later valid answer
#[test]
fn only_a_valid_answer_ends_the_run() {
    let cases = [
        ("schema", vec![], r#"{"text":3}"#, "input_invalid"),
        (
            "afterTool deny",
            vec![once(false, Decision::Deny { reason: "R-deny".to_owned() })],
            r#"{"text":"early"}"#,
            "R-deny",
        ),
        (
            "afterTool guide",
            vec![once(false, Decision::Guide { feedback: "F-after".to_owned() })],
            r#"{"text":"early"}"#,
            "F-after",
        ),
        (
            "beforeTool guide",
            vec![once(true, Decision::Guide { feedback: "F-before".to_owned() })],
            r#"{"text":"early"}"#,
            "F-before",
        ),
    ];
    for (label, middleware, input, mark) in cases {
        let Answering { agent, model, .. } = answering(
            vec![tool_turn(&[call("c1", "answer", input)]), answer_turn("late", "c2")],
            Options { middleware, ..Options::default() },
        );
        let result = run_result(&agent, label);
        assert_eq!(model.sent().len(), 2, "{label}");
        assert!(tool_results_of(model.sent().get(1)).contains(mark), "{label}");
        assert_eq!(result.stop_reason, Some(StopReason::End), "{label}");
        assert_eq!(result.output, Some(json!({ "card": "late" })), "{label}");
    }
}

fn proceeding() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.after_model = Some(Arc::new(|_, _| future::ready(Ok(Decision::Proceed)).boxed()));
    middleware
}

/// FR-TC5: given endOn: 'answer' and a complete reply holding text and no tool call, with no
/// middleware and with an afterModel middleware that proceeds, when it runs, then no text.delta is
/// emitted, the usage event comes before run.error tool_call_missing, no tool runs and
/// RunResult.output is undefined
#[test]
fn a_reply_without_tool_calls_fails() {
    for middleware in [vec![], vec![proceeding()]] {
        let Answering { agent, ran, .. } = answering(
            vec![text(&["The answer ", "is 42."])],
            Options { middleware, ..Options::default() },
        );
        let (events, result) =
            drive(agent.run("What is the answer?", RunOptions::default()).expect("starts"));
        assert!(deltas(&events).is_empty());
        let types: Vec<Value> = events.iter().map(|event| json!(event)["type"].clone()).collect();
        assert_eq!(types[types.len() - 2..], [json!("usage"), json!("run.error")]);
        assert_eq!(json!(events.last())["error"]["code"], "tool_call_missing");
        assert!(!types.contains(&json!("tool.call")));
        assert!(ran.lock().expect("unpoisoned").is_empty());
        assert_eq!(result.output, None);
        assert_eq!(
            result.error.map(|error| error.code),
            Some(Some("tool_call_missing".to_owned()))
        );
    }
}

/// FR-TC6: given endOn: 'answer', a model that first replies with text only then calls answer, and
/// an afterModel middleware that guides any reply without tool calls, when it runs, then no
/// text.delta is emitted, the second request holds the feedback and not the first reply's text,
/// and the run ends with end and the answer value
#[test]
fn a_guided_text_reply() {
    let mut guide = Middleware::default();
    guide.after_model = Some(Arc::new(|_, reply: Message| {
        let calls = match &reply {
            Message::Assistant { content } => {
                content.iter().any(|part| matches!(part, AssistantPart::ToolCall(_)))
            }
            _ => false,
        };
        let decision = if calls {
            Decision::Proceed
        } else {
            Decision::Guide { feedback: "Call the answer tool.".to_owned() }
        };
        future::ready(Ok(decision)).boxed()
    }));
    let Answering { agent, model, .. } = answering(
        vec![text(&["SENTINEL prose"]), answer_turn("card", "c2")],
        Options { middleware: vec![guide], ..Options::default() },
    );
    let (events, _) = drive(agent.run("Answer.", RunOptions::default()).expect("starts"));
    assert!(deltas(&events).is_empty());
    let second = json!(model.sent()[1].messages).to_string();
    assert!(second.contains("Call the answer tool."));
    assert!(!second.contains("SENTINEL"));
    assert_eq!(
        json!(events.last()),
        json!({ "type": "run.finished", "stopReason": "end", "output": { "card": "card" } })
    );
}

/// keeps reply order across a resume: an end tool call approved later wins over an earlier one,
/// not over a guided one (Regression: M4 T2b, 307b7dc)
#[test]
fn reply_order_across_a_resume() {
    let mut guide_third = Middleware::default();
    guide_third.before_tool = Some(Arc::new(|_, call| {
        let decision = if call.call_id == "c3" {
            Decision::Guide { feedback: "Not now.".to_owned() }
        } else {
            Decision::Proceed
        };
        future::ready(Ok(decision)).boxed()
    }));
    let Answering { agent, .. } = answering(
        vec![tool_turn(&[
            call("c1", "answer", r#"{"text":"early"}"#),
            call("c2", "answer", r#"{"text":"approved"}"#),
            call("c3", "answer", r#"{"text":"guided"}"#),
        ])],
        Options {
            answer_needs_approval: Some(|input| input["text"] == "approved"),
            middleware: vec![guide_third],
            ..Options::default()
        },
    );
    let saved = round_trip(run_result(&agent, "Three answers.").state);
    assert_eq!(json!(saved.end_output), json!({ "value": { "card": "early" } }));
    let approvals: Approvals = [(
        saved.approvals[0].request_id.clone(),
        ApprovalAnswer::Approved { input: None, content: None },
    )]
    .into();
    let resumed =
        block_on(agent.resume(&saved, approvals, RunOptions::default()).expect("resumes").result());
    assert_eq!(resumed.stop_reason, Some(StopReason::End));
    assert_eq!(resumed.output, Some(json!({ "card": "approved" })));
}
