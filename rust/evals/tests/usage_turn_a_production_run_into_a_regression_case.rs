// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/turn-a-production-run-into-a-regression-case.test.ts
//!
//! Task: keep a good production run as a regression case. Replaying the saved golden set needs
//! `run_golden_set` (M15 T21c2); this file shows which runs a case can record.

mod support;

use lugos_core::{AgentOptions, Budget, ErrorCode, RunOptions, Tool, define_agent};
use lugos_evals::{RunSource, case_from_run};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::json;
use std::sync::Arc;
use support::{Returning, collect, part};

/// given a run that did not end with end, when caseFromRun records it, then it throws
/// LugosConfigError naming the stop reason, since a case records a successful run
#[test]
fn a_run_that_did_not_end_with_end_is_refused() {
    let search = Returning {
        name: "search".to_owned(),
        description: "Search the help centre.".to_owned(),
        output: json!({ "hits": ["refunds-policy"] }),
    };
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.tools = vec![Arc::new(search) as Arc<dyn Tool>];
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

    let error = case_from_run(RunSource::Events { id: "cut-short", input, events: &events })
        .expect_err("a max_steps run is refused");

    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("stop reason max_steps"), "{}", error.message);
}
