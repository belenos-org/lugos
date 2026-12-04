// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The tracer's run beyond FR-C1: its result alone, its default ids, its result fold.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, FinishReason, ModelStreamPart, RunResult, StopReason,
    UnifiedFinishReason, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, SequentialIds, text_turn};

fn usage(input: u64, output: u64) -> Usage {
    Usage {
        input_tokens: input,
        output_tokens: output,
        ..Usage::default()
    }
}

/// Awaiting the result alone runs the run and folds its events.
#[test]
fn result_alone_runs_the_run() {
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["a", "b"], 2, 1)]));
    let mut options = AgentOptions::default();
    options.ids = Some(Arc::new(SequentialIds::default()));
    let result = block_on(define_agent(model, options).run("Hi").result());
    assert_eq!(
        serde_json::to_value(result).expect("a result has a JSON form"),
        json!({ "output": "ab", "stopReason": "end", "usage": { "inputTokens": 2, "outputTokens": 1 } })
    );
}

/// Without an id generator, a run's ids are distinct version-4 UUIDs.
#[test]
fn default_ids_are_uuids() {
    let model = Arc::new(ScriptedModel::new(vec![
        text_turn(&["a"], 1, 1),
        text_turn(&["b"], 1, 1),
    ]));
    let agent = define_agent(model, AgentOptions::default());
    let mut ids = Vec::new();
    for _ in 0..2 {
        for event in block_on(agent.run("Hi").collect::<Vec<_>>()) {
            match event {
                AgentEvent::RunStarted { run_id, .. } => ids.push(run_id),
                AgentEvent::TextDelta { message_id, .. } => ids.push(message_id),
                _ => {}
            }
        }
    }
    ids.dedup();
    assert_eq!(ids.len(), 4, "{ids:?}");
    for id in &ids {
        let groups: Vec<&str> = id.split('-').collect();
        assert_eq!(
            groups.iter().map(|group| group.len()).collect::<Vec<_>>(),
            [8, 4, 4, 4, 12]
        );
        assert!(
            id.chars()
                .all(|c| c == '-' || c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        );
        assert!(groups[2].starts_with('4'), "version 4: {id}");
        assert!("89ab".contains(&groups[3][..1]), "variant 10: {id}");
    }
    assert_eq!(
        ids.iter().collect::<std::collections::BTreeSet<_>>().len(),
        4
    );
}

/// Until the worst-case estimate is ported (T15a), a count the model did not report is charged
/// as 0 and the usage is marked estimated.
#[test]
fn unreported_usage_is_marked_estimated() {
    let finish = ModelStreamPart::Finish {
        finish_reason: FinishReason {
            unified: UnifiedFinishReason::Stop,
            raw: None,
        },
        usage: None,
    };
    let model = Arc::new(ScriptedModel::new(vec![vec![finish]]));
    let events = block_on(
        define_agent(model, AgentOptions::default())
            .run("Hi")
            .collect::<Vec<_>>(),
    );
    let expected = Usage {
        estimated: true,
        ..usage(0, 0)
    };
    assert!(
        events.contains(&AgentEvent::Usage { usage: expected }),
        "{events:?}"
    );
    assert!(events.contains(&AgentEvent::RunFinished {
        stop_reason: StopReason::End,
        output: Some(json!("")),
    }));
}

/// The result sums each usage (details kept when either side has them, estimated if either is),
/// and keeps the last output a run.finished carried, JSON null included.
#[test]
fn result_folds_usage_and_output() {
    let detailed = Usage {
        cached_input_tokens: Some(4),
        estimated: true,
        ..usage(10, 2)
    };
    let with_reasoning = Usage {
        reasoning_tokens: Some(1),
        ..usage(1, 1)
    };
    let result = RunResult::from_events(&[
        AgentEvent::StepStarted { step: 1 },
        AgentEvent::Usage { usage: detailed },
        AgentEvent::Usage {
            usage: with_reasoning,
        },
        AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(Value::Null),
        },
    ]);
    assert_eq!(
        serde_json::to_value(result).expect("a result has a JSON form"),
        json!({
            "output": null,
            "stopReason": "end",
            "usage": {
                "inputTokens": 11, "outputTokens": 3, "cachedInputTokens": 4,
                "reasoningTokens": 1, "estimated": true
            }
        })
    );
    let unfinished = RunResult::from_events(&[AgentEvent::RunFinished {
        stop_reason: StopReason::Interrupted,
        output: None,
    }]);
    assert_eq!(
        serde_json::to_value(unfinished).expect("a result has a JSON form"),
        json!({ "stopReason": "interrupted", "usage": { "inputTokens": 0, "outputTokens": 0 } })
    );
}
