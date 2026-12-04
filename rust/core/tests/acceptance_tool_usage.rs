// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/tool-usage.test.ts
//!
//! Usage reported by a tool (M13, ADR 0016, section 6): `ctx.report_usage`, charged when the tool
//! call settles, journaled with its outcome and charged exactly once across a recovery. A Rust
//! count is a `u64`: the reference's invalid counts (`-1`, `1.5`) are written as 2^53, the first
//! integer a JSON number of the reference cannot hold exactly, as FR-B6's port does. A Rust
//! `needs_approval` gets the same context type as `execute`: its reports are ignored instead of its
//! reporter being absent.

mod support;

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, BoxError, Budget, Decision, Effect, Elicitation, JournalEntry, Middleware,
    PartialUsage, RunOptions, RunResult, Save, SerializedRunState, ToolContext, ToolElicitation,
    ToolOutput, Usage, define_agent,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::save_port::{SaveAnswer, save_port};
use support::{ScriptedModel, TestTool, object, settings, text_turn, tool, tool_turn};

fn usage_of(events: &[AgentEvent]) -> Vec<Usage> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect()
}

fn kinds(events: &[AgentEvent]) -> Vec<String> {
    events.iter().map(|event| json!(event)["type"].as_str().expect("a type").to_owned()).collect()
}

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

fn reported(input: Option<u64>, output: Option<u64>) -> PartialUsage {
    PartialUsage { input_tokens: input, output_tokens: output, ..PartialUsage::default() }
}

const MODEL_USAGE: (u64, u64) = (10, 5);
const ANSWER_USAGE: (u64, u64) = (20, 7);

fn model_usage() -> Usage {
    usage(MODEL_USAGE.0, MODEL_USAGE.1)
}

fn answer_usage() -> Usage {
    usage(ANSWER_USAGE.0, ANSWER_USAGE.1)
}

/// A read tool named `work` whose `execute` is given.
fn work<F>(execute: F) -> TestTool
where
    F: Fn(Value, ToolContext) -> Result<ToolOutput, BoxError> + Send + Sync + 'static,
{
    let mut work =
        tool("work", move |input, ctx| futures::future::ready(execute(input, ctx)).boxed());
    work.spec.description = "Works.".to_owned();
    work.spec.input_schema = object(json!({ "type": "object" }));
    work
}

struct Ran {
    model: Arc<ScriptedModel>,
    events: Vec<AgentEvent>,
    result: RunResult,
}

/// Runs an agent over `tool` whose model calls it once, then answers.
fn run_with(tool: TestTool, middleware: Vec<Middleware>, max_output_tokens: Option<u64>) -> Ran {
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "work", "{}")]),
        text_turn(&["Done."], ANSWER_USAGE.0, ANSWER_USAGE.1),
    ]));
    let mut options = settings::<()>("worker");
    options.tools = vec![tool.arc()];
    options.middleware = middleware;
    let mut budget = Budget::new(3);
    budget.max_output_tokens = max_output_tokens;
    let agent = define_agent(model.clone(), budget, options).expect("a valid agent");
    let mut run = agent.run("Work.", RunOptions::default()).expect("the run starts");
    let events = block_on(async {
        let mut events = Vec::new();
        while let Some(event) = run.next().await {
            events.push(event);
        }
        events
    });
    let result = block_on(run.result());
    Ran { model, events, result }
}

fn before_model(hook: impl Fn(&lugos_core::StepContext) + Send + Sync + 'static) -> Middleware {
    let mut middleware = Middleware::default();
    middleware.before_model = Some(Arc::new(move |ctx| {
        hook(&ctx);
        futures::future::ready(Ok(Decision::Proceed)).boxed()
    }));
    middleware
}

/// FR-CTX9: given tools that report usage then return, throw, ask, report late, report invalid
/// counts, and a needsApproval predicate that reports, when each runs in an agent, then each
/// settled call gives one usage event holding the sum, emitted when it settles, before its
/// tool.result or the interrupt event, the interrupted state including it; the throwing tool is
/// charged; the late and the predicate reports are ignored; invalid counts are dropped and the
/// usage is estimated; RunResult.usage and the next StepContext.usage include it
#[test]
fn tool_usage_is_charged_when_the_call_settles() {
    reported_usage_matches_its_fixture();

    // Reports twice, then returns.
    let seen = Arc::new(Mutex::new(Vec::new()));
    let watched = Arc::clone(&seen);
    let watch = before_model(move |ctx| watched.lock().expect("unpoisoned").push(ctx.usage));
    let twice = run_with(
        work(|_, ctx| {
            ctx.report_usage(reported(Some(10), Some(5)));
            let mut more = reported(Some(1), Some(1));
            more.cached_input_tokens = Some(2);
            ctx.report_usage(more);
            Ok(ToolOutput::Value(json!("worked")))
        }),
        vec![watch],
        None,
    );
    let summed = Usage { cached_input_tokens: Some(2), ..usage(11, 6) };
    assert_eq!(usage_of(&twice.events), [model_usage(), summed, answer_usage()]);
    let all = kinds(&twice.events);
    let at = all.iter().position(|kind| kind == "tool.call").expect("a tool call");
    assert_eq!(all[at..at + 3], ["tool.call", "usage", "tool.result"]);
    assert_eq!(twice.result.usage, Usage { cached_input_tokens: Some(2), ..usage(41, 18) });
    assert_eq!(
        *seen.lock().expect("unpoisoned"),
        [usage(0, 0), Usage { cached_input_tokens: Some(2), ..usage(21, 11) }]
    );

    // Reports, then throws: charged all the same.
    let thrown = run_with(
        work(|_, ctx| {
            ctx.report_usage(reported(Some(3), Some(2)));
            Err("broken".into())
        }),
        vec![],
        None,
    );
    assert_eq!(usage_of(&thrown.events), [model_usage(), usage(3, 2), answer_usage()]);

    // Reports, then asks: the usage event comes before the interrupt, and the state holds it.
    let asked = run_with(
        work(|_, ctx| {
            ctx.report_usage(reported(Some(4), Some(1)));
            let question = Elicitation {
                message: "Which one?".to_owned(),
                requested_schema: object(json!({ "type": "object" })),
            };
            Ok(ToolOutput::Elicitation(ToolElicitation::new(question)))
        }),
        vec![],
        None,
    );
    let all = kinds(&asked.events);
    assert_eq!(all[all.len() - 4..], ["tool.call", "usage", "interrupt", "run.finished"]);
    assert_eq!(usage_of(&asked.events).last(), Some(&usage(4, 1)));
    assert_eq!(asked.result.state.map(|state| state.usage), Some(usage(14, 6)));

    // Reports after its outcome settled: ignored.
    let later: Arc<Mutex<Option<ToolContext>>> = Arc::new(Mutex::new(None));
    let kept = Arc::clone(&later);
    let reporter = Arc::clone(&later);
    let late = run_with(
        work(move |_, ctx| {
            *kept.lock().expect("unpoisoned") = Some(ctx);
            Ok(ToolOutput::Value(json!("worked")))
        }),
        vec![before_model(move |ctx| {
            if ctx.step == 2 {
                if let Some(ctx) = reporter.lock().expect("unpoisoned").as_ref() {
                    ctx.report_usage(reported(Some(100), Some(100)));
                }
            }
        })],
        None,
    );
    assert!(later.lock().expect("unpoisoned").is_some());
    assert_eq!(usage_of(&late.events), [model_usage(), answer_usage()]);

    // Invalid counts: dropped, and the usage is estimated.
    let invalid = run_with(
        work(|_, ctx| {
            ctx.report_usage(reported(Some(1 << 53), Some(1 << 53)));
            Ok(ToolOutput::Value(json!("worked")))
        }),
        vec![],
        None,
    );
    assert_eq!(
        usage_of(&invalid.events),
        [model_usage(), Usage { estimated: true, ..usage(0, 0) }, answer_usage()]
    );

    // A missing count is zero, a tool's worst case: the usage stays exact.
    let partial = run_with(
        work(|_, ctx| {
            ctx.report_usage(reported(Some(50), None));
            Ok(ToolOutput::Value(json!("worked")))
        }),
        vec![],
        None,
    );
    assert_eq!(usage_of(&partial.events)[1], usage(50, 0));
    assert_eq!(partial.result.usage, usage(80, 12));

    // A needsApproval predicate's reports are ignored.
    let mut predicate = work(|_, _| Ok(ToolOutput::Value(json!("worked"))));
    predicate.approval = Some(Box::new(|_, ctx| {
        ctx.report_usage(reported(Some(9), Some(9)));
        false
    }));
    let predicate = run_with(predicate, vec![], None);
    assert_eq!(usage_of(&predicate.events), [model_usage(), answer_usage()]);
}

/// The scenario of the code fixture `tool-usage/reported-twice` (FR-LANG21): two tools that report
/// usage in one reply; the fixture compares per step, as their order follows the executions'.
fn reported_usage_matches_its_fixture() {
    let mut work = work(|_, ctx| {
        ctx.report_usage(reported(Some(10), Some(5)));
        let mut more = reported(Some(1), Some(1));
        more.cached_input_tokens = Some(2);
        ctx.report_usage(more);
        Ok(ToolOutput::Value(json!("worked")))
    });
    work.spec.description = "Works.".to_owned();
    let probe = tool("probe", |_, ctx: ToolContext| {
        ctx.report_usage(reported(Some(3), Some(2)));
        futures::future::ready(Ok(ToolOutput::Value(json!("probed")))).boxed()
    });
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "work", "{}"), ("c2", "probe", "{}")]),
        text_turn(&["Done."], 20, 7),
    ]));
    let mut options = settings::<()>("worker");
    options.tools = vec![work.arc(), probe.arc()];
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run("Work.", RunOptions::default()).expect("the run starts").collect());
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": RunResult::from_events(&events) }));
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/tool-usage/reported-twice.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    assert_eq!(per_step(&lines), per_step(&expected));
}

/// The lines of each step, as a sorted multiset of their JSON texts.
fn per_step(lines: &[Value]) -> Vec<Vec<String>> {
    let mut steps: Vec<Vec<String>> = vec![Vec::new()];
    for line in lines {
        if line["type"] == "step.started" {
            steps.push(Vec::new());
        }
        steps.last_mut().expect("a step").push(line.to_string());
    }
    for step in &mut steps {
        step.sort();
    }
    steps
}

/// FR-CTX10: given budget maxOutputTokens 100 and a tool that reports outputTokens 60, then one
/// that reports outputTokens 200, when the run's next step is planned, then the next request's
/// maxOutputTokens is 100 minus the model's and the tool's output tokens, and with 200 the run
/// ends with budget before the next model call
#[test]
fn tool_usage_counts_against_the_budget() {
    let reporting = |output: u64| {
        work(move |_, ctx| {
            ctx.report_usage(reported(Some(0), Some(output)));
            Ok(ToolOutput::Value(json!("worked")))
        })
    };
    let sixty = run_with(reporting(60), vec![], Some(100));
    let bounds: Vec<Option<u64>> =
        sixty.model.sent().iter().map(|request| request.max_output_tokens).collect();
    assert_eq!(bounds, [Some(100), Some(35)]);

    let two_hundred = run_with(reporting(200), vec![], Some(100));
    assert_eq!(two_hundred.model.sent().len(), 1);
    assert_eq!(two_hundred.result.stop_reason, Some(lugos_core::StopReason::Budget));
}

struct Crash {
    events: Vec<AgentEvent>,
    state: SerializedRunState,
    journal: Vec<JournalEntry>,
}

/// FR-CTX30: given a durable run whose write tool reports { inputTokens: 5, outputTokens: 3 },
/// killed after its settle save point, then killed after the next save point, when each is
/// recovered, then the tool is not executed again and its usage is charged exactly once across
/// the usage events of the two executions; the remaining charges are the model calls
#[test]
fn tool_usage_is_charged_once_across_a_recovery() {
    let executed = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&executed);
    let build = move |turns: Vec<Vec<lugos_core::ModelStreamPart>>| {
        let counter = Arc::clone(&counter);
        let mut write = work(move |_, ctx| {
            counter.fetch_add(1, Ordering::SeqCst);
            ctx.report_usage(reported(Some(5), Some(3)));
            Ok(ToolOutput::Value(json!("written")))
        });
        write.effect = Effect::Write;
        let mut options = settings::<()>("writer");
        options.tools = vec![write.arc()];
        let model = Arc::new(ScriptedModel::new(turns));
        define_agent(model, Budget::new(3), options).expect("a valid agent")
    };
    let answer = || text_turn(&["Done."], ANSWER_USAGE.0, ANSWER_USAGE.1);
    // Runs until the save that `kill` picks, which is written but whose execution then dies.
    let killed_at = |kill: Box<dyn Fn(&Save) -> bool + Send + Sync>| {
        let killed = Arc::new(Mutex::new(None::<usize>));
        let port = Arc::new(save_port().answering(move |save, index| {
            let mut killed = killed.lock().expect("unpoisoned");
            if killed.is_none() && kill(save) {
                *killed = Some(index);
            }
            if *killed == Some(index) { SaveAnswer::Lost } else { SaveAnswer::Ok }
        }));
        let mut options = RunOptions::default();
        options.durable = Some(port.clone());
        let agent = build(vec![tool_turn(&[("c1", "work", "{}")]), answer()]);
        let events = block_on(port.collect(agent.run("Write.", options).expect("the run starts")));
        let saves = port.saved();
        let mut journal: BTreeMap<String, JournalEntry> = BTreeMap::new();
        let mut keys = Vec::new();
        for save in &saves {
            if let Save::Begin { entry } | Save::Settle { entry } = save {
                if !journal.contains_key(&entry.key) {
                    keys.push(entry.key.clone());
                }
                journal.insert(entry.key.clone(), entry.clone());
            }
        }
        let state = saves
            .iter()
            .rev()
            .find_map(|save| match save {
                Save::Checkpoint { state, .. } => Some(state.clone()),
                _ => None,
            })
            .expect("a checkpoint");
        let journal = keys.iter().map(|key| journal[key].clone()).collect();
        Crash { events, state, journal }
    };
    let recover = |crash: &Crash| {
        let port = Arc::new(save_port().with_journal(crash.journal.clone()));
        let mut options = RunOptions::default();
        options.durable = Some(port.clone());
        let agent = build(vec![answer()]);
        block_on(
            port.collect(agent.resume(&crash.state, BTreeMap::new(), options).expect("resumes")),
        )
    };
    let tool_charges = |events: &[AgentEvent]| {
        usage_of(events).into_iter().filter(|usage| *usage == self::usage(5, 3)).count()
    };

    // Killed after the settle save point: recovered from the reply checkpoint.
    executed.store(0, Ordering::SeqCst);
    let after_settle = killed_at(Box::new(|save| matches!(save, Save::Settle { .. })));
    assert_eq!(
        after_settle.state.saved.as_ref().map(|saved| json!(saved)),
        Some(json!({ "point": "reply" }))
    );
    let from_reply = recover(&after_settle);
    assert_eq!(executed.load(Ordering::SeqCst), 1);
    let both: Vec<AgentEvent> = after_settle.events.iter().chain(&from_reply).cloned().collect();
    assert_eq!(tool_charges(&both), 1);
    assert_eq!(usage_of(&from_reply), [usage(5, 3), answer_usage()]);
    assert_eq!(
        from_reply.last().map(|event| json!(event)),
        Some(json!({ "type": "run.finished", "stopReason": "end", "output": "Done." }))
    );

    // Killed after the next save point, the second model checkpoint.
    executed.store(0, Ordering::SeqCst);
    let settled = Arc::new(Mutex::new(false));
    let after_next = killed_at(Box::new(move |save| {
        let mut settled = settled.lock().expect("unpoisoned");
        if matches!(save, Save::Settle { .. }) {
            *settled = true;
        }
        *settled
            && matches!(save, Save::Checkpoint { point: lugos_core::CheckpointPoint::Model, .. })
    }));
    assert_eq!(after_next.state.step, 2);
    assert_eq!(
        after_next.state.saved.as_ref().map(|saved| json!(saved)),
        Some(json!({ "point": "model" }))
    );
    assert_eq!(after_next.state.usage, usage(15, 8));
    let from_model = recover(&after_next);
    assert_eq!(executed.load(Ordering::SeqCst), 1);
    let both: Vec<AgentEvent> = after_next.events.iter().chain(&from_model).cloned().collect();
    assert_eq!(tool_charges(&both), 1);
    assert!(usage_of(&from_model).first().is_some_and(|lost| lost.estimated));
}
