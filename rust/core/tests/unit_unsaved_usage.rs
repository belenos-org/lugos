// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/unit/unsaved-usage.test.ts
//!
//! Usage held behind a save that fails or is fenced out (M16, ADR 0020 §3 as amended in T2): a
//! failed save still reports the usage its execution charged; a lost one leaves it to the
//! execution that continues from the record, which charges it once (FR-CTX30). The reference's
//! `core/test/unit/unsaved-usage.test.ts`, written during the pin window (FR-FU5). A Rust save
//! port cannot throw: a rejected and a thrown save are both an `Err`.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use lugos_core::machine::{
    Command, LoopInput, Recovering, RunState, Setup, Start, initial_run_state, transition,
};
use lugos_core::{
    AgentEvent, Budget, CheckpointPoint, Effect, JournalEntry, Message, PartialUsage, RunOptions,
    RunResult, Save, SettledOutcome, ToolOutput, ToolSpec, Usage, define_agent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::save_port::{SaveAnswer, point, save_port};
use support::{ScriptedModel, object, settings, text_turn, tool, tool_turn};

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

fn tool_usage() -> Usage {
    usage(5, 3)
}

fn model_usage() -> Usage {
    usage(10, 5)
}

fn usage_of(events: &[AgentEvent]) -> Vec<Usage> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect()
}

fn sum(usages: &[Usage]) -> Usage {
    usages.iter().fold(Usage::default(), |sum, usage| sum.add(usage))
}

fn kinds(events: &[AgentEvent]) -> Vec<String> {
    events.iter().map(|event| json!(event)["type"].as_str().expect("a type").to_owned()).collect()
}

fn code_of(event: Option<&AgentEvent>) -> Option<String> {
    match event {
        Some(AgentEvent::RunError { error }) => error.code.clone(),
        _ => None,
    }
}

struct Ran {
    events: Vec<AgentEvent>,
    result: RunResult,
    saves: Vec<Save>,
}

/// Runs the writer durably; the first save that `pick` matches gets `answer`, the others `Ok`.
fn failing_at(pick: fn(&Save) -> bool, answer: SaveAnswer) -> Ran {
    let failed = Mutex::new(None::<usize>);
    let port = Arc::new(save_port().answering(move |save, index| {
        let mut failed = failed.lock().expect("unpoisoned");
        if failed.is_none() && pick(save) {
            *failed = Some(index);
        }
        if *failed == Some(index) { answer } else { SaveAnswer::Ok }
    }));
    let mut write = tool("write", |_, ctx| {
        ctx.report_usage(PartialUsage {
            input_tokens: Some(5),
            output_tokens: Some(3),
            ..PartialUsage::default()
        });
        futures::future::ready(Ok(ToolOutput::Value(json!("written")))).boxed()
    });
    write.spec.description = "Writes.".to_owned();
    write.effect = Effect::Write;
    let mut options = settings::<()>("writer");
    options.tools = vec![write.arc()];
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "write", "{}")]),
        text_turn(&["Done."], 20, 7),
    ]));
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.durable = Some(port.clone());
    let run = agent.run("Write.", run_options).expect("the run starts");
    let (events, result) = block_on(async {
        let mut run = run;
        let events = port.collect(&mut run).await;
        (events, run.result().await)
    });
    Ran { events, result, saves: port.saved() }
}

/// The lines of the event fixture `unsaved-usage/failed-settle-save`, after its header.
fn fixture_lines() -> Vec<serde_json::Value> {
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/unsaved-usage/failed-settle-save.jsonl"
    ))
    .expect("the fixture is readable");
    fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-FU4: given a durable run whose write tool reports usage and whose settle save is rejected,
/// throws or is answered lost, when the execution ends, then a failed save gives the held
/// run.started, the held usage in order, then run.error run_store_failed, with no tool result,
/// model call or further save, and the usage events sum to RunResult.usage; a lost save gives
/// run.error lease_lost without the held usage, as before
#[test]
fn a_failed_settle_save_reports_its_held_usage() {
    for answer in [SaveAnswer::Reject, SaveAnswer::Throw] {
        let failed = failing_at(|save| point(save) == "settle", answer);
        assert_eq!(
            kinds(&failed.events),
            ["run.started", "step.started", "usage", "tool.call", "usage", "run.error"],
            "{answer:?}"
        );
        assert_eq!(code_of(failed.events.last()).as_deref(), Some("run_store_failed"));
        assert_eq!(usage_of(&failed.events), [model_usage(), tool_usage()], "{answer:?}");
        assert_eq!(failed.result.usage, sum(&usage_of(&failed.events)), "{answer:?}");
        assert_eq!(failed.saves.last().map(point).as_deref(), Some("settle"), "{answer:?}");
        // The event fixture `unsaved-usage/failed-settle-save` (FR-FU17), line for line.
        let mut lines: Vec<serde_json::Value> =
            failed.events.iter().map(|event| json!(event)).collect();
        lines.push(json!({ "result": RunResult::from_events(&failed.events) }));
        assert_eq!(lines, fixture_lines(), "{answer:?}");
    }

    let lost = failing_at(|save| point(save) == "settle", SaveAnswer::Lost);
    assert_eq!(
        kinds(&lost.events),
        ["run.started", "step.started", "usage", "tool.call", "run.error"]
    );
    assert_eq!(code_of(lost.events.last()).as_deref(), Some("lease_lost"));
    assert_eq!(lost.result.usage, model_usage());
}

/// FR-FU4: given the transition of a recovery whose created save holds a journaled tool usage
/// and a recovery from the model checkpoint whose created save holds the lost model call's
/// charge, when the save fails, then the usage events it emits sum to what the execution added
/// to its state's usage; when the save is lost, it emits run.started and run.error only
#[test]
fn a_failed_created_save_of_a_recovery_reports_its_held_usage() {
    let user: Message = serde_json::from_value(
        json!({ "role": "user", "content": [{ "type": "text", "text": "Write." }] }),
    )
    .expect("a message");
    let reply: Message = serde_json::from_value(json!({
        "role": "assistant",
        "content": [{ "type": "tool-call", "callId": "c1", "name": "write", "input": "{}" }],
    }))
    .expect("a message");
    let spec = ToolSpec {
        name: "write".to_owned(),
        description: "Writes.".to_owned(),
        input_schema: object(json!({ "type": "object" })),
    };
    let journal = vec![JournalEntry {
        key: "r:1:0".to_owned(),
        attempt: None,
        outcome: Some(SettledOutcome::Returned {
            value: json!("written"),
            usage: Some(PartialUsage {
                input_tokens: Some(5),
                output_tokens: Some(3),
                ..PartialUsage::default()
            }),
        }),
    }];
    let restored = |messages: Vec<Message>| -> RunState {
        let mut setup = Setup::new(Budget::new(3));
        setup.tools = vec![spec.clone()];
        let mut state = initial_run_state("writer", messages, setup);
        state.step = 1;
        state.usage = model_usage();
        state.journal = journal.clone();
        state
    };
    for (state, point) in [
        (restored(vec![user.clone(), reply]), CheckpointPoint::Reply),
        (restored(vec![user]), CheckpointPoint::Model),
    ] {
        let mut start = Start::new("r", 0, "m");
        start.recovering = Some(Recovering { point, message_id: "m2".to_owned() });
        let started = transition(&state, LoopInput::Start(start));
        assert!(
            matches!(started.commands.as_slice(), [Command::Save(_)]),
            "{point:?}: {:?}",
            started.commands
        );
        let failed =
            transition(&started.state, LoopInput::StoreFailed { message: "down".to_owned() });
        let events: Vec<AgentEvent> = failed
            .commands
            .iter()
            .filter_map(|command| match command {
                Command::Emit(event) => Some(event.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(kinds(&events), ["run.started", "usage", "run.error"], "{point:?}");
        assert_eq!(state.usage.add(&sum(&usage_of(&events))), failed.state.usage, "{point:?}");
        assert!(failed.state.after.is_empty(), "{point:?}");

        let lost = transition(&started.state, LoopInput::LeaseLost);
        let lost_kinds: Vec<String> = lost
            .commands
            .iter()
            .map(|command| match command {
                Command::Emit(event) => kinds(std::slice::from_ref(event)).remove(0),
                _ => String::new(),
            })
            .collect();
        assert_eq!(lost_kinds, ["run.started", "run.error"], "{point:?}");
    }
}
