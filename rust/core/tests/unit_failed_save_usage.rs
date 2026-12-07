// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/unit/failed-save-usage.test.ts
//!
//! Generated durable runs whose saves fail or are lost (M16, FR-FU4): the usage events of an
//! execution count every model call and tool call it charged, but what a lost save held. The
//! reference's `core/test/unit/failed-save-usage.test.ts`, ported at the pin move (M16 T12), with
//! the same seed and draws; the FR-FU5 machine test of the transition stays apart. A Rust port
//! cannot throw: a rejected and a thrown save are both an `Err`.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, Budget, Effect, FinishReason, ModelStreamPart, PartialUsage, ReportedUsage,
    RunOptions, Save, ToolCall, ToolOutput, UnifiedFinishReason, define_agent,
};
use serde_json::json;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use support::save_port::{SaveAnswer, point, save_port};
use support::{ScriptedModel, Seeded, settings, tool};

/// Input and output tokens.
type Tokens = (u64, u64);

/// A model reply: the tool it calls (none for a final text answer), its usage, and what the tool
/// reports when it runs, if anything.
#[derive(Debug, Clone)]
struct Turn {
    tool: Option<&'static str>,
    usage: Tokens,
    reports: Option<Tokens>,
}

/// The replies, and the save that gets `answer`; the others are answered `Ok`.
#[derive(Debug)]
struct Scenario {
    turns: Vec<Turn>,
    fail_at: usize,
    answer: SaveAnswer,
}

fn generate(random: &mut Seeded) -> Scenario {
    let usage = |random: &mut Seeded| (random.int(0, 50), random.int(0, 50));
    let length = random.int(1, 5);
    let mut turns = Vec::new();
    for at in 0..length {
        if at == length - 1 {
            turns.push(Turn { tool: None, usage: usage(random), reports: None });
            continue;
        }
        let tool = if random.chance(0.6) { "write" } else { "read" };
        if random.chance(0.7) {
            let used = usage(random);
            turns.push(Turn { tool: Some(tool), usage: used, reports: Some(usage(random)) });
        } else {
            turns.push(Turn { tool: Some(tool), usage: usage(random), reports: None });
        }
    }
    let fail_at = usize::try_from(random.int(0, 4 * length)).expect("a small index");
    let answer = [SaveAnswer::Reject, SaveAnswer::Throw, SaveAnswer::Lost]
        [usize::try_from(random.int(0, 2)).expect("a small index")];
    Scenario { turns, fail_at, answer }
}

fn reply(at: usize, turn: &Turn) -> Vec<ModelStreamPart> {
    let mut parts = Vec::new();
    let unified = match turn.tool {
        Some(name) => {
            parts.push(ModelStreamPart::ToolCall(ToolCall {
                call_id: format!("c{}", at + 1),
                name: name.to_owned(),
                input: "{}".to_owned(),
            }));
            UnifiedFinishReason::ToolCalls
        }
        None => {
            parts.push(ModelStreamPart::TextDelta { delta: "Done.".to_owned() });
            UnifiedFinishReason::Stop
        }
    };
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason { unified, raw: None },
        usage: Some(ReportedUsage {
            input_tokens: Some(turn.usage.0),
            output_tokens: Some(turn.usage.1),
            ..ReportedUsage::default()
        }),
    });
    parts
}

struct Outcome {
    reported: Tokens,
    result: Tokens,
    charged: Tokens,
    failed: bool,
    end: String,
}

/// Runs a scenario; the expected usage is counted from the doubles, not from the core.
fn run_scenario(scenario: &Scenario) -> Outcome {
    let turns: Vec<Vec<ModelStreamPart>> =
        scenario.turns.iter().enumerate().map(|(at, turn)| reply(at, turn)).collect();
    let model = Arc::new(ScriptedModel::new(turns));
    let reports = Arc::new(Mutex::new((0_u64, 0_u64, None::<Tokens>)));
    let make = |name: &str, effect: Effect| {
        let model = Arc::clone(&model);
        let reports = Arc::clone(&reports);
        let planned: Vec<Option<Tokens>> = scenario.turns.iter().map(|turn| turn.reports).collect();
        let mut made = tool(name, move |_, ctx| {
            let calls = model.sent().len();
            let report = planned.get(calls.wrapping_sub(1)).copied().flatten();
            let mut held = reports.lock().expect("unpoisoned");
            held.2 = report;
            if let Some((input, output)) = report {
                ctx.report_usage(PartialUsage {
                    input_tokens: Some(input),
                    output_tokens: Some(output),
                    ..PartialUsage::default()
                });
                held.0 += input;
                held.1 += output;
            }
            futures::future::ready(Ok(ToolOutput::Value(json!("done")))).boxed()
        });
        made.spec.description = "Works.".to_owned();
        made.effect = effect;
        made.arc()
    };
    let fail_at = scenario.fail_at;
    let answer = scenario.answer;
    let port =
        Arc::new(save_port().answering(
            move |_, index| {
                if index == fail_at { answer } else { SaveAnswer::Ok }
            },
        ));
    let mut options = settings::<()>("a");
    options.tools = vec![make("read", Effect::Read), make("write", Effect::Write)];
    let steps = u64::try_from(scenario.turns.len()).expect("a few steps");
    let agent = define_agent(model.clone(), Budget::new(steps), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.durable = Some(port.clone());
    let run = agent.run("Go", run_options).expect("the run starts");
    let (events, result) = block_on(async {
        let mut run = run;
        let events = port.collect(&mut run).await;
        (events, run.result().await)
    });

    let calls = model.sent().len();
    let mut charged = scenario
        .turns
        .iter()
        .take(calls)
        .fold((0, 0), |sum, turn| (sum.0 + turn.usage.0, sum.1 + turn.usage.1));
    let (tool_input, tool_output, last_report) = *reports.lock().expect("unpoisoned");
    charged = (charged.0 + tool_input, charged.1 + tool_output);
    // A settle save answered lost leaves its tool's usage to the execution that holds the run.
    let saves: Vec<Save> = port.saved();
    let fenced = saves.get(fail_at);
    if answer == SaveAnswer::Lost && fenced.map(point).as_deref() == Some("settle") {
        if let Some((input, output)) = last_report {
            charged = (charged.0 - input, charged.1 - output);
        }
    }
    let reported = events.iter().fold((0, 0), |sum, event| match event {
        AgentEvent::Usage { usage } => (sum.0 + usage.input_tokens, sum.1 + usage.output_tokens),
        _ => sum,
    });
    let end = match events.last() {
        Some(AgentEvent::RunError { error }) => error.code.clone().unwrap_or_default(),
        Some(event) => json!(event)["type"].as_str().unwrap_or_default().to_owned(),
        None => String::new(),
    };
    Outcome {
        reported,
        result: (result.usage.input_tokens, result.usage.output_tokens),
        charged,
        failed: fenced.is_some(),
        end,
    }
}

/// FR-FU4: given 200 durable runs generated from a fixed seed, with read and write tools that
/// report usage, and one save rejected, thrown or answered lost at a generated save point, when
/// each runs, then its usage events sum to every model call and tool call it charged, except a
/// tool usage held behind a lost settle save, and to RunResult.usage
#[test]
fn generated_runs_report_the_usage_they_charged() {
    let mut random = Seeded::new(20_261_207);
    let mut ends = BTreeSet::new();
    for index in 0..200 {
        let scenario = generate(&mut random);
        let outcome = run_scenario(&scenario);
        let label = format!("case {index}: {scenario:?}");
        assert_eq!(outcome.reported, outcome.charged, "{label}");
        assert_eq!(outcome.result, outcome.reported, "{label}");
        if !outcome.failed {
            assert_eq!(outcome.end, "run.finished", "{label}");
        }
        ends.insert(outcome.end);
    }
    assert_eq!(
        ends.into_iter().collect::<Vec<_>>(),
        ["lease_lost", "run.finished", "run_store_failed"]
    );
}
