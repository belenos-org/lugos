// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/model-port-cases.test.ts
//!
//! The cases of `model_port_contract`, each checked against ports that break its rule: each case
//! fails on the violation it names, and only on it. Rust aborts a model call by dropping its
//! stream, so the contract has no abort case (divergence D-3).

use futures::executor::block_on;
use lugos_core::{FinishReason, ModelStreamPart, UnifiedFinishReason};
use lugos_testing::{
    FakeModel, ModelPortScenario, fake_model, model_port_contract, model_port_scenarios,
};
use serde_json::json;

/// An edit of a scenario's reply.
type Edit = fn(Vec<ModelStreamPart>) -> Vec<ModelStreamPart>;

const ORDERING: &str = "its last part is its only finish or error part";
const TOOL_CALL: &str = "whose input is a string";
const ID: &str = "provider:model";

/// The failure messages of the cases whose name contains `fragment`, for ports scripted with each
/// scenario's reply edited by `edit`, under `id`.
fn failures(edit: Edit, id: &'static str, fragment: &str) -> Vec<String> {
    let cases = model_port_contract(move |scenario: &ModelPortScenario| -> FakeModel {
        fake_model(vec![edit(scenario.reply.clone())]).with_id(id)
    });
    let cases: Vec<_> = cases.into_iter().filter(|case| case.name.contains(fragment)).collect();
    assert!(!cases.is_empty());
    cases.iter().filter_map(|case| block_on(case.run()).err()).collect()
}

fn finish() -> ModelStreamPart {
    ModelStreamPart::Finish {
        finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
        usage: None,
    }
}

fn error(text: &str) -> ModelStreamPart {
    ModelStreamPart::Error { error: json!(text), request_sent: None }
}

fn is_finish(part: &ModelStreamPart) -> bool {
    matches!(part, ModelStreamPart::Finish { .. })
}

/// names each case once
#[test]
fn names_each_case_once() {
    let names: Vec<String> = model_port_contract(|scenario: &ModelPortScenario| {
        fake_model(vec![scenario.reply.clone()])
    })
    .into_iter()
    .map(|case| case.name)
    .collect();
    let unique: std::collections::BTreeSet<&String> = names.iter().collect();
    assert_eq!(unique.len(), names.len());
    assert!(!names.is_empty());
}

/// accepts an error part as the terminal part
#[test]
fn accepts_an_error_part_as_the_terminal_part() {
    let ends_with_error = |reply: Vec<ModelStreamPart>| {
        let mut parts: Vec<_> = reply.into_iter().filter(|part| !is_finish(part)).collect();
        parts.push(error("overloaded"));
        parts
    };
    assert_eq!(failures(ends_with_error, "fake:model", ORDERING), Vec::<String>::new());
}

/// fails the ordering case on %s
#[test]
fn fails_the_ordering_case() {
    let edits: [(&str, Edit); 3] = [
        ("no terminal part", |reply| reply.into_iter().filter(|part| !is_finish(part)).collect()),
        ("two finish parts", |reply| [reply, vec![finish()]].concat()),
        ("a finish then an error part", |reply| [reply, vec![error("x")]].concat()),
    ];
    for (name, edit) in edits {
        let messages = failures(edit, "fake:model", ORDERING);
        assert_eq!(messages.len(), model_port_scenarios().len(), "{name}");
        for message in messages {
            assert!(message.contains("finish or error"), "{name}: {message}");
        }
    }
}

/// fails the tool-call case when the tool-call scenario yields no tool-call part
#[test]
fn fails_the_tool_call_case_without_a_tool_call() {
    let no_tool_call = |reply: Vec<ModelStreamPart>| {
        reply.into_iter().filter(|part| !matches!(part, ModelStreamPart::ToolCall(_))).collect()
    };
    let messages = failures(no_tool_call, "fake:model", TOOL_CALL);
    assert_eq!(messages.len(), 1);
    assert!(messages[0].contains("no tool-call part"), "{}", messages[0]);
}

/// fails the id case for the id %j
#[test]
fn fails_the_id_case_for_a_malformed_id() {
    let ids: [&'static str; 5] = ["", "model", ":model", "provider:", "my provider:model"];
    for id in ids {
        assert_eq!(failures(|reply| reply, id, ID).len(), 1, "{id:?}");
    }
}

/// accepts the id %j
#[test]
fn accepts_a_provider_model_id() {
    for id in ["openai-compatible:gpt-4o-mini", "local:llama3:8b"] {
        assert_eq!(failures(|reply| reply, id, ID), Vec::<String>::new(), "{id:?}");
    }
}
