// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts
//!
//! Task: keep a good production run as a regression case, save the golden set as JSONL, and
//! replay it against a later version of the agent.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{Agent, AgentOptions, Budget, ErrorCode, RunOptions, Tool, define_agent};
use lugos_evals::{
    EvalCase, Expected, GoldenSet, RunCase, RunSource, TrajectoryEntry, TrajectoryOptions,
    TrajectoryOrder, case_from_run, format_cases, read_cases, run_golden_set, trajectory_match,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;
use support::{Returning, collect, part};

fn search() -> Arc<dyn Tool> {
    Arc::new(Returning {
        name: "search".to_owned(),
        description: "Search the help centre.".to_owned(),
        output: json!({ "hits": ["refunds-policy"] }),
    })
}

// The agent in production: it searches once, then answers. The scripted model stands in for
// the real one, so the test runs offline.
fn help_desk(search_query: &str, answer: &str) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.instructions = Some("Answer from the help centre only.".to_owned());
    options.tools = vec![search()];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("run")));
    let model = fake_model(vec![
        vec![
            part(json!({ "type": "tool-call", "callId": "c1", "name": "search",
                "input": json!(search_query).to_string() })),
            part(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } })),
        ],
        vec![
            part(json!({ "type": "text-delta", "delta": answer })),
            part(json!({ "type": "finish", "finishReason": { "unified": "stop" } })),
        ],
    ]);
    define_agent(Arc::new(model), Budget::new(3), options).expect("a valid agent")
}

/// given a run a reviewer marked as good, when caseFromRun records it and the golden set is
/// saved and replayed, then the replay scores its tool calls against the recorded ones
#[test]
fn a_saved_case_replays_against_a_later_version() {
    let input = "When are refunds paid?";
    let events = collect(
        help_desk("refunds", "Within 14 days.").run(input, RunOptions::default()).expect("a run"),
    );

    // The application keeps the input and the events it logged; the case id is its own.
    let source = RunSource::Events { id: "refund-delay", input: &input.into(), events: &events };
    let recorded: RunCase = case_from_run(source).expect("an ended run");

    let trajectory =
        vec![TrajectoryEntry::Input { name: "search".to_owned(), input: json!("refunds") }];
    let expected: Expected = Expected {
        output: Some(json!("Within 14 days.")),
        trajectory: Some(trajectory),
        ..Expected::default()
    };
    assert_eq!(recorded, RunCase { id: "refund-delay".to_owned(), input: input.into(), expected });

    // Saved next to the code as JSONL, so the golden set is versioned with the application.
    let jsonl = format_cases(&[EvalCase::from(recorded)]);
    let saved = read_cases(&jsonl).expect("the saved cases read");

    // A later version searches differently: the trajectory scorer catches it.
    let replay = |query: &'static str| {
        let run = move |_case: &EvalCase, _trial: u64| {
            Ok(help_desk(query, "Within 14 days.").run(input, RunOptions::default())?.boxed())
        };
        let scorers = vec![trajectory_match(TrajectoryOptions::new(TrajectoryOrder::Same))];
        let report = block_on(run_golden_set(&GoldenSet::new(saved.clone(), run, scorers)));
        report.expect("the set runs").scorers["trajectoryMatch"].mean
    };
    assert_eq!(replay("refunds"), Some(1.0));
    assert_eq!(replay("refund delay"), Some(0.0));
}

/// given a run that did not end with end, when caseFromRun records it, then it throws
/// LugosConfigError naming the stop reason, since a case records a successful run
#[test]
fn a_run_that_did_not_end_with_end_is_refused() {
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.tools = vec![search()];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("run")));
    let model = fake_model(vec![vec![
        part(
            json!({ "type": "tool-call", "callId": "c1", "name": "search", "input": "\"refunds\"" }),
        ),
        part(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } })),
    ]]);
    let too_short = define_agent(Arc::new(model), Budget::new(1), options).expect("a valid agent");
    let input = "When are refunds paid?";
    let events = collect(too_short.run(input, RunOptions::default()).expect("the run starts"));

    let error =
        case_from_run(RunSource::Events { id: "cut-short", input: &input.into(), events: &events })
            .expect_err("a max_steps run is refused");

    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("stop reason max_steps"), "{}", error.message);
}
