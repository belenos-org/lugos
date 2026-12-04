// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/pin-the-clock-and-ids.test.ts
//!
//! Task: make a run repeatable by pinning its time and ids with `fixed_clock` and
//! `sequential_ids`. Without them an agent reads the system time and draws random UUIDs, so two
//! runs of the same test differ. FR-K1 (`usage_script_a_model.rs`) shows them beside a scripted
//! model.

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Clock, FinishReason, IdGen, ModelStreamPart, RunOptions,
    UnifiedFinishReason, define_agent,
};
use lugos_testing::{FixedClock, SequentialIds, fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;

/// given an agent with fixedClock and sequentialIds, when the same test runs twice, then both runs
/// emit the same events, byte for byte, with ids run-1, run-2…; without a prefix the ids are id-1,
/// id-2…, and each generator counts on its own
#[test]
fn pinned_runs_are_repeatable() {
    let run_once = || {
        let finish = ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
            usage: None,
        };
        let model =
            fake_model(vec![vec![ModelStreamPart::TextDelta { delta: "Hi".to_owned() }, finish]]);
        let mut options = AgentOptions::<()>::default();
        options.name = "greeter".to_owned();
        options.clock = Some(Arc::new(fixed_clock(1_767_225_600_000, 1_000)));
        options.ids = Some(Arc::new(sequential_ids("run-")));
        let agent = define_agent(Arc::new(model), Budget::new(1), options).expect("a valid agent");
        block_on(
            agent
                .run("Hello", RunOptions::default())
                .expect("the run starts")
                .collect::<Vec<AgentEvent>>(),
        )
    };

    let first = run_once();
    let text = |events: &[AgentEvent]| serde_json::to_string(events).expect("JSON");
    assert_eq!(text(&run_once()), text(&first));
    assert_eq!(json!(first[0])["runId"], "run-1");
    let delta = first.iter().find(|event| matches!(event, AgentEvent::TextDelta { .. }));
    assert_eq!(json!(delta)["messageId"], "run-2");

    // The reference's default prefix is id-; Rust names it. Each generator counts on its own.
    let ids: SequentialIds = sequential_ids("id-");
    assert_eq!([ids.next_id(), ids.next_id()], ["id-1", "id-2"]);
    let messages = sequential_ids("msg_");
    let runs = sequential_ids("run_");
    assert_eq!(
        [messages.next_id(), runs.next_id(), messages.next_id()],
        ["msg_1", "run_1", "msg_2"]
    );
}

/// given fixedClock(start, step), when now() is read, then it returns start first and advances
/// by step on each reading; without a step it never advances
#[test]
fn a_fixed_clock_starts_at_start_and_advances_by_step() {
    let clock: FixedClock = fixed_clock(10, 5);
    assert_eq!([clock.now(), clock.now(), clock.now()], [10, 15, 20]);

    // The most common surprise: a clock without a step stays at start, so every duration is 0.
    let frozen = fixed_clock(1_767_225_600_000, 0);
    assert_eq!(frozen.now() - frozen.now(), 0);

    // Each clock keeps its own time.
    let a = fixed_clock(3, 0);
    let b = fixed_clock(100, 1);
    assert_eq!([a.now(), b.now(), a.now(), b.now()], [3, 100, 3, 101]);
}
