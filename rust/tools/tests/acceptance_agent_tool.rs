// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/acceptance/agent-tool.test.ts
//!
//! FR-CTX20 to FR-CTX24 (ADR 0016, section 11): `agent_tool` runs a child agent inside a tool call.
//! Its outcome becomes the tool's, its usage is charged to the parent, its interrupts surface as
//! the parent's returned ask, and its ids derive from the parent call's idempotency key. A Rust
//! error code is one of lugos's own, so the child's coded error is `run_store_failed` where the
//! reference writes `x`. A tool future runs only while it is polled (divergence D-6): after the
//! parent's abort, the child sees it when the parent's residual tool calls are driven.

mod support;

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use futures::future::{BoxFuture, ready};
use lugos_core::{
    AbortController, Agent, AgentEvent, AgentOptions, ApprovalAnswer, ApprovalRequest, Approvals,
    BoxError, Budget, Decision, DenialAction, Effect, Elicitation, ErrorCode, IdGen, LugosError,
    Message, Middleware, ModelStreamPart, RunOptions, RunResult, SerializedRunState, StopReason,
    Tool, ToolContext, ToolElicitation, ToolOutput, ToolPart, ToolResult, ToolResultKind, ToolSpec,
    Usage, define_agent,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use lugos_tools::{AgentToolOptions, agent_tool};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Saves, call_turn, collect, fixture, lines_of, results_in, text_turn};

type Turn = Vec<ModelStreamPart>;
type Seen = Arc<Mutex<Vec<String>>>;
type Factory<C> = Arc<dyn Fn(Arc<dyn IdGen>) -> Result<Agent<C>, LugosError> + Send + Sync>;

fn delegate() -> Turn {
    call_turn(&[("p1", "delegate", json!({ "task": "Do it." }))], None)
}

fn usage(input: u64, output: u64) -> Value {
    json!({ "inputTokens": input, "outputTokens": output })
}

fn usage_in(events: &[AgentEvent]) -> Vec<Usage> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect()
}

fn interrupts_in(events: &[AgentEvent]) -> Vec<(ApprovalRequest, SerializedRunState)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((request.clone(), (**state).clone())),
            _ => None,
        })
        .collect()
}

fn finished_in(events: &[AgentEvent]) -> Option<AgentEvent> {
    events.iter().rev().find(|event| matches!(event, AgentEvent::RunFinished { .. })).cloned()
}

fn finished(stop_reason: StopReason, output: Option<&str>) -> Option<AgentEvent> {
    Some(AgentEvent::RunFinished { stop_reason, output: output.map(|text| json!(text)) })
}

type Run<C> = Arc<
    dyn Fn(Value, ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync,
>;

/// A tool the child's model may call: `name:<idempotency key>` goes into `seen` at each execution.
struct ChildTool<C = ()> {
    name: String,
    effect: Effect,
    needs_approval: bool,
    execute: Run<C>,
}

fn child_tool(name: &str, effect: Effect, seen: &Seen) -> ChildTool {
    let (seen, tool) = (Arc::clone(seen), name.to_owned());
    let execute: Run<()> = Arc::new(move |_, ctx| {
        seen.lock().expect("unpoisoned").push(format!("{tool}:{}", ctx.idempotency_key));
        ready(Ok(ToolOutput::Value(json!(format!("{tool} done"))))).boxed()
    });
    ChildTool { name: name.to_owned(), effect, needs_approval: false, execute }
}

impl<C: Send + Sync> Tool<C> for ChildTool<C> {
    fn spec(&self) -> ToolSpec {
        let input_schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
        ToolSpec {
            name: self.name.clone(),
            description: format!("The {} tool.", self.name),
            input_schema,
        }
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        ready(Ok(self.needs_approval)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        (self.execute)(input, ctx)
    }
}

/// A child factory over one scripted model, which keeps its place across the child's segments.
fn child_of(
    script: Vec<Turn>,
    tools: Vec<Arc<dyn Tool>>,
    middleware: Vec<Middleware>,
    budget: Budget,
) -> (Arc<FakeModel>, Factory<()>) {
    let model = Arc::new(fake_model(script));
    let shared = Arc::clone(&model);
    let factory: Factory<()> = Arc::new(move |ids| {
        let mut options = AgentOptions::default();
        options.name = "child".to_owned();
        options.tools = tools.clone();
        options.middleware = middleware.clone();
        options.ids = Some(ids);
        define_agent(shared.clone(), budget, options)
    });
    (model, factory)
}

/// A parent over `tool`, with its model's script; `end_on` makes the tool's value its output.
fn parent_of(tool: Arc<dyn Tool>, script: Vec<Turn>, end_on: bool) -> (Arc<FakeModel>, Agent) {
    let model = Arc::new(fake_model(script));
    let mut options = AgentOptions::default();
    options.name = "parent".to_owned();
    options.end_on = end_on.then(|| tool.spec().name);
    options.tools = vec![tool];
    (Arc::clone(&model), define_agent(model, Budget::new(4), options).expect("a parent"))
}

fn delegating(effect: Effect, child: Factory<()>) -> AgentToolOptions {
    AgentToolOptions::new("delegate", "Delegates.", effect, move |ids| child(ids))
}

fn budget(max_steps: u64, max_output_tokens: Option<u64>) -> Budget {
    let mut budget = Budget::new(max_steps);
    budget.max_output_tokens = max_output_tokens;
    budget
}

/// The tool result of a parent that delegates once to `child`, then answers.
fn outcome(child: Factory<()>) -> ToolResult {
    let tool = agent_tool(delegating(Effect::Read, child));
    let (_, agent) = parent_of(tool, vec![delegate(), text_turn("Parent done.", None)], false);
    results_in(&collect(agent.run("Go.", RunOptions::default()).expect("a run")))[0].clone()
}

fn failed_naming(result: &ToolResult, texts: &[&str]) {
    assert_eq!(
        (result.kind, &result.output["code"]),
        (ToolResultKind::Error, &json!("tool_failed"))
    );
    for text in texts {
        assert!(result.output.to_string().contains(text), "{} names {text}", result.output);
    }
}

/// FR-CTX20: given agentTool with onEvent, over a child that ends with output "done", children
/// that stop with max_steps, budget and a run.error coded x, and a parent aborted while its child
/// waits, when each parent runs, then the tool result is "done", each stop gives a tool_failed
/// result naming the reason or the code, and on the abort onEvent receives the child run.finished
/// with aborted and the parent ends aborted
#[test]
fn the_child_outcome_is_the_tool_outcome() {
    child_ending_done_matches_its_fixture();
    let seen: Seen = Arc::default();
    let (_, done) = child_of(vec![text_turn("done", None)], vec![], vec![], Budget::new(4));
    let value = ToolResult {
        call_id: "p1".to_owned(),
        name: "delegate".to_owned(),
        kind: ToolResultKind::Value,
        output: json!("done"),
        content: None,
    };
    assert_eq!(outcome(done), value);

    let look = || -> Arc<dyn Tool> { Arc::new(child_tool("look", Effect::Read, &seen)) };
    let looping = child_of(
        vec![call_turn(&[("c1", "look", json!({}))], None)],
        vec![look()],
        vec![],
        Budget::new(1),
    );
    failed_naming(&outcome(looping.1), &["max_steps"]);

    let spending = call_turn(&[("c1", "look", json!({}))], Some(usage(5, 10)));
    let spending = child_of(vec![spending], vec![look()], vec![], budget(4, Some(10)));
    failed_naming(&outcome(spending.1), &["budget"]);

    let mut broken = Middleware::default();
    broken.prepare_model = Some(Arc::new(|_, _| {
        ready(Err(LugosError::new(ErrorCode::RunStoreFailed, "the child broke").into())).boxed()
    }));
    let failing = child_of(vec![text_turn("never", None)], vec![], vec![broken], Budget::new(4));
    failed_naming(&outcome(failing.1), &["run_store_failed", "the child broke"]);

    // The abort: the child's tool aborts the parent, then waits until its own signal fires.
    let controller = AbortController::new();
    let abort = controller.clone();
    let mut hanging = child_tool("wait", Effect::Read, &seen);
    hanging.execute = Arc::new(move |_, ctx| {
        abort.abort();
        async move {
            ctx.signal.fired().await;
            Err(BoxError::from("aborted"))
        }
        .boxed()
    });
    let child_events: Arc<Mutex<Vec<AgentEvent>>> = Arc::default();
    let record = Arc::clone(&child_events);
    let slow = child_of(
        vec![call_turn(&[("c1", "wait", json!({}))], None)],
        vec![Arc::new(hanging)],
        vec![],
        Budget::new(4),
    );
    let mut options = delegating(Effect::Read, slow.1);
    options.on_event = Some(Arc::new(move |event| {
        record.lock().expect("unpoisoned").push(event.clone());
        Ok(())
    }));
    let (_, agent) = parent_of(agent_tool(options), vec![delegate()], false);
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let mut run = agent.run("Go.", run_options).expect("a run");
    let parent_events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    block_on(run.residual());
    assert_eq!(
        child_events.lock().expect("unpoisoned").last().cloned(),
        finished(StopReason::Aborted, None)
    );
    assert_eq!(RunResult::from_events(&parent_events).stop_reason, Some(StopReason::Aborted));

    // An onEvent that fails stops the child, and its usage is still charged, once.
    let sinking = child_of(
        vec![
            call_turn(&[("c1", "look", json!({}))], Some(usage(100, 70))),
            text_turn("done", Some(usage(10, 10))),
        ],
        vec![look()],
        vec![],
        Budget::new(4),
    );
    let mut throwing = delegating(Effect::Read, sinking.1);
    throwing.on_event = Some(Arc::new(|event| match event {
        AgentEvent::ToolCall { .. } => Err(BoxError::from("sink down")),
        _ => Ok(()),
    }));
    let (_, sunk) = parent_of(
        agent_tool(throwing),
        vec![
            call_turn(&[("p1", "delegate", json!({ "task": "Do it." }))], Some(usage(1, 1))),
            text_turn("Parent done.", Some(usage(1, 1))),
        ],
        false,
    );
    let sunk_events = collect(sunk.run("Go.", RunOptions::default()).expect("a run"));
    failed_naming(&results_in(&sunk_events)[0], &["sink down"]);
    assert_eq!(sinking.0.requests().len(), 1);
    let charged = RunResult::from_events(&sunk_events).usage;
    assert_eq!(charged, Usage { input_tokens: 102, output_tokens: 72, ..Usage::default() });
}

/// The fixture's scenario: a child that ends with `done`, under a parent with a fixed clock and
/// sequential ids (FR-LANG21).
fn child_ending_done_matches_its_fixture() {
    let child_model = Arc::new(fake_model(vec![text_turn("done", None)]));
    let child = move |ids: Arc<dyn IdGen>| {
        let mut options = AgentOptions::<()>::default();
        options.name = "child".to_owned();
        options.ids = Some(ids);
        define_agent(child_model.clone(), Budget::new(4), options)
    };
    let tool = agent_tool(AgentToolOptions::new("delegate", "Delegates.", Effect::Read, child));
    let model = fake_model(vec![delegate(), text_turn("Parent done.", None)]);
    let mut options = AgentOptions::default();
    options.name = "parent".to_owned();
    options.tools = vec![tool];
    options.clock = Some(Arc::new(fixed_clock(0, 1)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(Arc::new(model), Budget::new(4), options).expect("a parent");
    let events = collect(agent.run("Go.", RunOptions::default()).expect("a run"));
    assert_eq!(lines_of(&events), fixture("agent-tool/child-ends-done"));
}

/// FR-CTX21: given a parent with budget { maxOutputTokens: 100 } and an agentTool whose child's
/// model reports outputTokens: 70, when the parent runs, then a usage event emitted when the tool
/// call settles and before its tool.result carries the child's usage, RunResult.usage includes it,
/// and the parent's next request has maxOutputTokens reduced by it, or the run stops with budget
/// when nothing is left
#[test]
fn the_child_usage_is_charged_to_the_parent() {
    let run = |child_output: u64| {
        let (_, child) = child_of(
            vec![text_turn("done", Some(usage(30, child_output)))],
            vec![],
            vec![],
            Budget::new(4),
        );
        let model = Arc::new(fake_model(vec![
            call_turn(&[("p1", "delegate", json!({ "task": "Do it." }))], Some(usage(10, 5))),
            text_turn("Parent done.", Some(usage(40, 2))),
        ]));
        let mut options = AgentOptions::default();
        options.name = "parent".to_owned();
        options.tools = vec![agent_tool(delegating(Effect::Read, child))];
        let agent = define_agent(model.clone(), budget(4, Some(100)), options).expect("a parent");
        let events = collect(agent.run("Go.", RunOptions::default()).expect("a run"));
        (RunResult::from_events(&events), events, model)
    };

    let (result, events, model) = run(70);
    let kinds: Vec<String> = events
        .iter()
        .map(|event| match event {
            AgentEvent::Usage { usage } => format!("usage:{}", usage.output_tokens),
            other => json!(other)["type"].as_str().unwrap_or_default().to_owned(),
        })
        .collect();
    let at = |kind: &str| kinds.iter().position(|each| each == kind).expect("present");
    assert!(at("usage:70") > at("tool.call") && at("usage:70") < at("tool.result"));
    let child = Usage { input_tokens: 30, output_tokens: 70, ..Usage::default() };
    assert!(usage_in(&events).contains(&child));
    assert_eq!(result.usage, Usage { input_tokens: 80, output_tokens: 77, ..Usage::default() });
    assert_eq!(model.requests()[1].max_output_tokens, Some(100 - 5 - 70));

    let (spent, _, model) = run(95);
    assert_eq!(spent.stop_reason, Some(StopReason::Budget));
    assert_eq!(model.requests().len(), 1);

    // A child whose usage is estimated is charged to the parent as estimated.
    let (_, unsure) = child_of(
        vec![text_turn("done", Some(json!({ "outputTokens": 10 })))],
        vec![],
        vec![],
        Budget::new(4),
    );
    let (_, parent) = parent_of(
        agent_tool(delegating(Effect::Read, unsure)),
        vec![delegate(), text_turn("Parent done.", None)],
        false,
    );
    let estimated = collect(parent.run("Go.", RunOptions::default()).expect("a run"));
    let tens: Vec<bool> = usage_in(&estimated)
        .iter()
        .filter(|usage| usage.output_tokens == 10)
        .map(|usage| usage.estimated)
        .collect();
    assert_eq!(tens, [true]);
}

/// The parent's one interrupt, and its state as a store gives it back.
fn interrupted(events: &[AgentEvent]) -> (ApprovalRequest, SerializedRunState) {
    let asks = interrupts_in(events);
    assert_eq!(asks.len(), 1, "one interrupt");
    let (request, state) = asks[0].clone();
    let saved = serde_json::from_value(json!(state)).expect("a stored state");
    (request, saved)
}

fn approve(request: &ApprovalRequest, content: Value) -> Approvals {
    let answer = ApprovalAnswer::Approved { input: None, content: Some(content) };
    Approvals::from([(request.request_id.clone(), answer)])
}

fn resume(agent: &Agent, saved: &SerializedRunState, approvals: Approvals) -> Vec<AgentEvent> {
    collect(agent.resume(saved, approvals, RunOptions::default()).expect("a resume"))
}

/// FR-CTX22: given children whose interrupts are two approvals, a returned elicitation, a
/// beforeModel hook's interrupt, and an elicitation with an approval, when each parent runs, ends
/// interrupted, is serialized and resumed approved or declined, then the ask's form and carry
/// describe the child's requests, an approved child resumes with the answers and the parent ends
/// with the child's output, a declined one never resumes, the mixed child gives tool_failed, and
/// each segment's usage is charged once
#[test]
fn the_child_interrupts_are_the_parent_ask() {
    let (segment1, segment2) = (usage(11, 3), usage(23, 7));

    // Two approvals in one reply: approved with one field true and one false.
    let seen: Seen = Arc::default();
    let needing = |name: &str, effect: Effect| -> Arc<dyn Tool> {
        let mut tool = child_tool(name, effect, &seen);
        tool.needs_approval = true;
        Arc::new(tool)
    };
    let approvals_child = || {
        child_of(
            vec![
                call_turn(
                    &[("c1", "pay", json!({})), ("c2", "mail", json!({}))],
                    Some(segment1.clone()),
                ),
                text_turn("Paid, not mailed.", Some(segment2.clone())),
            ],
            vec![needing("pay", Effect::Write), needing("mail", Effect::External)],
            vec![],
            Budget::new(4),
        )
    };
    let child_runs: Seen = Arc::default();
    let record = Arc::clone(&child_runs);
    let first = approvals_child();
    let mut options = delegating(Effect::Write, first.1);
    options.on_event = Some(Arc::new(move |event| {
        if let AgentEvent::RunStarted { run_id, .. } = event {
            record.lock().expect("unpoisoned").push(run_id.clone());
        }
        Ok(())
    }));
    let (_, parent) = parent_of(agent_tool(options), vec![delegate()], true);
    let events = collect(parent.run("Go.", RunOptions::default()).expect("a run"));
    let (request, saved) = interrupted(&events);
    // The carry holds the child's state: server state, which no client receives.
    let state = &request.carry.as_ref().expect("a carry")["state"];
    let child_run = child_runs.lock().expect("unpoisoned")[0].clone();
    assert_eq!(state["runId"], json!(child_run));
    let ids: Vec<Value> = state["approvals"]
        .as_array()
        .expect("requests")
        .iter()
        .map(|each| each["requestId"].clone())
        .collect();
    assert_eq!(ids.len(), 2);
    let schema = &request.elicitation.as_ref().expect("a form").requested_schema;
    // JSON object keys are sorted in Rust: `required` keeps the requests' order.
    assert_eq!(schema["required"], json!(ids));
    let mut keys: Vec<Value> =
        schema["properties"].as_object().expect("fields").keys().map(|key| json!(key)).collect();
    let mut sorted = ids.clone();
    keys.sort_by_key(Value::to_string);
    sorted.sort_by_key(Value::to_string);
    assert_eq!(keys, sorted);
    let described = schema["properties"].to_string();
    for text in ["pay needs approval", "pay", "write", "mail", "external"] {
        assert!(described.contains(text), "{described} names {text}");
    }
    let charged = |of: &Value| Usage {
        input_tokens: of["inputTokens"].as_u64().unwrap_or_default(),
        output_tokens: of["outputTokens"].as_u64().unwrap_or_default(),
        ..Usage::default()
    };
    assert!(usage_in(&events).contains(&charged(&segment1)));

    let field = |id: &Value| id.as_str().unwrap_or_default().to_owned();
    let answers = json!({ field(&ids[0]): true, field(&ids[1]): false });
    let resumed = resume(&parent, &saved, approve(&request, answers));
    assert_eq!(*seen.lock().expect("unpoisoned"), [format!("pay:{child_run}:1:0")]);
    assert_eq!(finished_in(&resumed), finished(StopReason::End, Some("Paid, not mailed.")));
    let charges: Vec<Usage> = usage_in(&events).into_iter().chain(usage_in(&resumed)).collect();
    assert_eq!(charges.iter().filter(|usage| usage.output_tokens == 3).count(), 1);
    assert_eq!(charges.iter().filter(|usage| usage.output_tokens == 7).count(), 1);
    // The denied mail call was refused inside the child.
    let last = first.0.requests()[1].messages.last().cloned();
    let Some(Message::Tool { content }) = last else { panic!("a tool message") };
    let kinds: Vec<ToolResultKind> = content
        .iter()
        .filter_map(|part| match part {
            ToolPart::ToolResult(result) => Some(result.kind),
            _ => None,
        })
        .collect();
    assert_eq!(kinds, [ToolResultKind::Value, ToolResultKind::Denied]);

    // The same asks declined: no child tool runs, and the child is not resumed.
    seen.lock().expect("unpoisoned").clear();
    let second = approvals_child();
    let (_, declining) = parent_of(
        agent_tool(delegating(Effect::Write, second.1)),
        vec![delegate(), text_turn("Not done.", None)],
        false,
    );
    let (asked, stored) =
        interrupted(&collect(declining.run("Go.", RunOptions::default()).expect("a run")));
    let decline = ApprovalAnswer::Denied { reason: None, action: Some(DenialAction::Decline) };
    let declined =
        resume(&declining, &stored, Approvals::from([(asked.request_id.clone(), decline)]));
    let refused = &results_in(&declined)[0];
    assert_eq!((refused.call_id.as_str(), refused.kind), ("p1", ToolResultKind::Denied));
    assert!(seen.lock().expect("unpoisoned").is_empty());
    assert_eq!(second.0.requests().len(), 1);
    assert_eq!(finished_in(&declined), finished(StopReason::End, Some("Not done.")));

    // A returned elicitation: its own form is forwarded, and the tool receives the content.
    let answers: Arc<Mutex<Vec<Value>>> = Arc::default();
    let form = json!({ "type": "object", "properties": { "city": { "type": "string" } }, "required": ["city"] });
    let question = Elicitation {
        message: "Which city?".to_owned(),
        requested_schema: form.as_object().cloned().unwrap_or_default(),
    };
    let ask_city = || -> Arc<dyn Tool> {
        let mut tool = child_tool("ask_city", Effect::Read, &seen);
        let (answers, question) = (Arc::clone(&answers), question.clone());
        tool.execute = Arc::new(move |_, ctx| {
            let output = match &ctx.answer {
                None => ToolOutput::Elicitation(ToolElicitation::new(question.clone())),
                Some(answer) => {
                    answers.lock().expect("unpoisoned").push(answer.clone());
                    ToolOutput::Value(json!("noted"))
                }
            };
            ready(Ok(output)).boxed()
        });
        Arc::new(tool)
    };
    let asking = child_of(
        vec![
            call_turn(&[("c1", "ask_city", json!({}))], Some(segment1.clone())),
            text_turn("Booked in Paris.", Some(segment2.clone())),
        ],
        vec![ask_city()],
        vec![],
        Budget::new(4),
    );
    let (_, elicit) =
        parent_of(agent_tool(delegating(Effect::Read, asking.1)), vec![delegate()], true);
    let (asked, stored) =
        interrupted(&collect(elicit.run("Go.", RunOptions::default()).expect("a run")));
    assert_eq!(asked.elicitation, Some(question.clone()));
    let elicited = resume(&elicit, &stored, approve(&asked, json!({ "city": "Paris" })));
    assert_eq!(*answers.lock().expect("unpoisoned"), [json!({ "city": "Paris" })]);
    assert_eq!(finished_in(&elicited), finished(StopReason::End, Some("Booked in Paris.")));

    // A beforeModel hook's interrupt: described by its reason only.
    let checked = Arc::new(Mutex::new(false));
    let mut gate = Middleware::default();
    gate.before_model = Some(Arc::new(move |_| {
        let mut checked = checked.lock().expect("unpoisoned");
        let decision = if *checked {
            Decision::Proceed
        } else {
            Decision::Interrupt { reason: "Check the spending first".to_owned() }
        };
        *checked = true;
        ready(Ok(decision)).boxed()
    }));
    let hooked = child_of(
        vec![text_turn("Checked.", Some(segment2.clone()))],
        vec![],
        vec![gate],
        Budget::new(4),
    );
    let (_, hook) =
        parent_of(agent_tool(delegating(Effect::Read, hooked.1)), vec![delegate()], true);
    let (asked, stored) =
        interrupted(&collect(hook.run("Go.", RunOptions::default()).expect("a run")));
    let properties =
        asked.elicitation.clone().expect("a form").requested_schema["properties"].clone();
    let fields: Vec<(&String, &Value)> = properties.as_object().expect("fields").iter().collect();
    assert_eq!(fields.len(), 1);
    assert_eq!(
        (&fields[0].1["type"], &fields[0].1["description"]),
        (&json!("boolean"), &json!("Check the spending first"))
    );
    let hooked_resumed =
        resume(&hook, &stored, approve(&asked, json!({ fields[0].0.clone(): true })));
    assert_eq!(finished_in(&hooked_resumed), finished(StopReason::End, Some("Checked.")));

    // An elicitation and an approval pending together: a flat form cannot hold both.
    let mixed = child_of(
        vec![call_turn(&[("c1", "ask_city", json!({})), ("c2", "pay", json!({}))], None)],
        vec![ask_city(), needing("pay", Effect::Write)],
        vec![],
        Budget::new(4),
    );
    let (_, mixed_parent) = parent_of(
        agent_tool(delegating(Effect::Read, mixed.1)),
        vec![delegate(), text_turn("Gave up.", None)],
        false,
    );
    let mixed_events = collect(mixed_parent.run("Go.", RunOptions::default()).expect("a run"));
    assert!(interrupts_in(&mixed_events).is_empty());
    failed_naming(&results_in(&mixed_events)[0], &[]);
}

/// Records the idempotency key of each execution of the tool it wraps.
struct Recording {
    tool: Arc<dyn Tool>,
    keys: Seen,
}

impl Tool for Recording {
    fn spec(&self) -> ToolSpec {
        self.tool.spec()
    }

    fn effect(&self) -> Effect {
        self.tool.effect()
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        self.tool.validate(input)
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.keys.lock().expect("unpoisoned").push(ctx.idempotency_key.clone());
        self.tool.execute(input, ctx)
    }
}

/// FR-CTX23: given a durable parent killed after its agent tool's journal entry began, a child
/// factory that uses its ids, and the agent tool with effect external, then read, when the run is
/// recovered, then the child's run id and its tools' idempotency keys are equal across the two
/// executions and derive from the parent call's idempotencyKey
#[test]
fn the_child_ids_derive_from_the_parent_call() {
    for effect in [Effect::External, Effect::Read] {
        let (run_ids, parent_keys, seen): (Seen, Seen, Seen) = Default::default();
        // A process's parent: the first one delegates; after the crash it only answers.
        let build = |script: Vec<Turn>| {
            let seen = Arc::clone(&seen);
            let child = move |ids: Arc<dyn IdGen>| {
                let model = fake_model(vec![
                    call_turn(&[("c1", "look", json!({}))], None),
                    text_turn("done", None),
                ]);
                let mut options = AgentOptions::default();
                options.name = "child".to_owned();
                options.tools = vec![Arc::new(child_tool("look", Effect::Read, &seen))];
                options.ids = Some(ids);
                define_agent(Arc::new(model), Budget::new(3), options)
            };
            let mut options = AgentToolOptions::new("delegate", "Delegates.", effect, child);
            let record = Arc::clone(&run_ids);
            options.on_event = Some(Arc::new(move |event| {
                if let AgentEvent::RunStarted { run_id, .. } = event {
                    record.lock().expect("unpoisoned").push(run_id.clone());
                }
                Ok(())
            }));
            let recording = Recording { tool: agent_tool(options), keys: Arc::clone(&parent_keys) };
            parent_of(Arc::new(recording), script, false).1
        };
        let durable = |saves: &Arc<Saves>| {
            let mut options = RunOptions::default();
            options.durable = Some(Arc::clone(saves) as Arc<dyn lugos_core::SavePort>);
            options
        };

        // The first process dies at the save after the child ran: the settle of an external tool,
        // the next checkpoint of a read one.
        let ran = Arc::clone(&seen);
        let killed = Arc::new(Saves::new(vec![], move |save| {
            !ran.lock().expect("unpoisoned").is_empty()
                && !matches!(save, lugos_core::Save::Begin { .. })
        }));
        collect(build(vec![delegate()]).run("Go.", durable(&killed)).expect("a run"));
        assert_eq!(seen.lock().expect("unpoisoned").len(), 1);
        let checkpoint = killed.checkpoint().expect("a checkpoint");

        let recovering = Arc::new(Saves::new(killed.entries(), |_| false));
        let answering = || build(vec![text_turn("Parent done.", None)]);
        let recovered = collect(
            answering()
                .resume(&checkpoint, Approvals::new(), durable(&recovering))
                .expect("a resume"),
        );
        if effect == Effect::External {
            let asks = interrupts_in(&recovered);
            assert!(asks[0].0.outcome_unknown.is_some());
            let state = recovering.checkpoint().expect("an interrupt state");
            let retrying = Arc::new(Saves::new(recovering.entries(), |_| false));
            let answer = ApprovalAnswer::Approved { input: None, content: None };
            let approvals = Approvals::from([(asks[0].0.request_id.clone(), answer)]);
            collect(answering().resume(&state, approvals, durable(&retrying)).expect("a resume"));
        }

        let (seen, keys, runs) = (
            seen.lock().expect("unpoisoned").clone(),
            parent_keys.lock().expect("unpoisoned").clone(),
            run_ids.lock().expect("unpoisoned").clone(),
        );
        assert_eq!((seen.len(), keys.len(), runs.len()), (2, 2, 2), "{effect:?}");
        assert_eq!(keys[1], keys[0]);
        assert_eq!(runs[1], runs[0]);
        assert!(runs[0].starts_with(&format!("{}:", keys[0])));
        assert_eq!(seen[1], seen[0]);
        assert_eq!(seen[0], format!("look:{}:1:0", runs[0]));
    }
}

struct Depth {
    depth: u32,
}

/// FR-CTX24: given agentTool with onEvent and a context mapping that adds a depth counter, when
/// the parent runs, then onEvent receives every child event in order, the parent's stream holds
/// none of them, and the child's tools receive the mapped context
#[test]
fn the_child_events_and_context_are_its_own() {
    let contexts: Arc<Mutex<Vec<u32>>> = Arc::default();
    let record = Arc::clone(&contexts);
    let look = ChildTool::<Depth> {
        name: "look".to_owned(),
        effect: Effect::Read,
        needs_approval: false,
        execute: Arc::new(move |_, ctx| {
            record.lock().expect("unpoisoned").push(ctx.context.depth);
            ready(Ok(ToolOutput::Value(json!("seen")))).boxed()
        }),
    };
    let look: Arc<dyn Tool<Depth>> = Arc::new(look);
    let child_model = Arc::new(fake_model(vec![
        call_turn(&[("c1", "look", json!({}))], None),
        text_turn("done", None),
    ]));
    let child_events: Arc<Mutex<Vec<AgentEvent>>> = Arc::default();
    let events_of = Arc::clone(&child_events);
    let child = move |ids: Arc<dyn IdGen>| {
        let mut options = AgentOptions::<Depth>::default();
        options.name = "child".to_owned();
        options.tools = vec![Arc::clone(&look)];
        options.ids = Some(ids);
        define_agent(child_model.clone(), Budget::new(3), options)
    };
    let mut options = AgentToolOptions::<Depth, Depth>::mapped(
        "delegate",
        "Delegates.",
        Effect::Read,
        child,
        |ctx: &ToolContext<Depth>| Depth { depth: ctx.context.depth + 1 },
    );
    options.on_event = Some(Arc::new(move |event| {
        events_of.lock().expect("unpoisoned").push(event.clone());
        Ok(())
    }));
    let mut parent_options = AgentOptions::<Depth>::default();
    parent_options.name = "parent".to_owned();
    parent_options.tools = vec![agent_tool(options)];
    let model = fake_model(vec![delegate(), text_turn("Parent done.", None)]);
    let parent = define_agent(Arc::new(model), Budget::new(3), parent_options).expect("a parent");

    let parent_events =
        collect(parent.run("Go.", RunOptions::new(Depth { depth: 0 })).expect("a run"));

    assert_eq!(*contexts.lock().expect("unpoisoned"), [1]);
    let child_events = child_events.lock().expect("unpoisoned");
    let kinds: Vec<Value> = child_events.iter().map(|event| json!(event)["type"].clone()).collect();
    let expected = [
        "run.started",
        "step.started",
        "usage",
        "tool.call",
        "tool.result",
        "step.started",
        "text.delta",
        "usage",
        "run.finished",
    ];
    assert_eq!(kinds, expected.map(|kind| json!(kind)));
    let AgentEvent::RunStarted { run_id, .. } = &child_events[0] else {
        panic!("run.started first")
    };
    assert!(!json!(parent_events).to_string().contains(run_id.as_str()));
    let started =
        parent_events.iter().filter(|event| matches!(event, AgentEvent::RunStarted { .. }));
    assert_eq!(started.count(), 1);
    let names: Vec<String> =
        results_in(&parent_events).into_iter().map(|result| result.name).collect();
    assert_eq!(names, ["delegate"]);
}
