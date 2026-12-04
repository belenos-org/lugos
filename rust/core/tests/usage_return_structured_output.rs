// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/return-structured-output.test.ts
//!
//! Task: get a typed value instead of text: give the agent an output schema; every request then
//! asks the model for JSON, and the final answer is parsed and checked before it becomes the
//! result's output, which the caller deserializes into its own type. lugos ships no JSON Schema
//! validator: `OutputSchema` pairs the JSON Schema sent to the model with the check of the answer,
//! a closure or, with `OutputSchema::of`, a serde type.

mod support;

use futures::executor::block_on;
use lugos_core::{
    AgentOptions, Budget, FinishReason, JsonSchema, ModelStreamPart, OutputSchema, ReportedUsage,
    ResponseFormat, RunOptions, StopReason, UnifiedFinishReason, define_agent,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, object};

fn say(deltas: &[&str]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<ModelStreamPart> = deltas
        .iter()
        .map(|delta| ModelStreamPart::TextDelta { delta: (*delta).to_owned() })
        .collect();
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
        usage: Some(ReportedUsage {
            input_tokens: Some(10),
            output_tokens: Some(5),
            ..ReportedUsage::default()
        }),
    });
    parts
}

/// The caller's own type.
#[derive(Debug, PartialEq, Deserialize)]
struct Invoice {
    total: f64,
    currency: String,
}

fn invoice_schema() -> JsonSchema {
    object(json!({
        "type": "object",
        "properties": { "total": { "type": "number" }, "currency": { "type": "string" } },
        "required": ["total", "currency"],
    }))
}

/// A check written by hand, as a validation library would provide one.
fn check_invoice(value: Value) -> Result<Value, Vec<String>> {
    if value["total"].is_number() && value["currency"].is_string() {
        Ok(value)
    } else {
        Err(vec!["total must be a number and currency a string".to_owned()])
    }
}

fn extractor(
    turns: Vec<Vec<ModelStreamPart>>,
    output: OutputSchema,
    max_steps: u64,
) -> (lugos_core::Agent, Arc<ScriptedModel>) {
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = AgentOptions::<()>::default();
    options.name = "invoices".to_owned();
    options.output = Some(output);
    let agent = define_agent(model.clone(), Budget::new(max_steps), options).expect("valid");
    (agent, model)
}

/// given an output schema, when the model answers with valid JSON, then every request asks for
/// JSON with the schema and result.output is the typed object
#[test]
fn valid_json_becomes_the_typed_output() {
    let output = OutputSchema::new(invoice_schema(), check_invoice);
    let (agent, model) =
        extractor(vec![say(&[r#"{"total": 129.5,"#, r#" "currency": "EUR"}"#])], output, 2);

    let run = agent.run("Extract the invoice: total 129.50 EUR.", RunOptions::default());
    let result = block_on(run.expect("the run starts").result());

    let json = ResponseFormat::Json { schema: invoice_schema() };
    assert_eq!(model.sent()[0].response_format, json);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let invoice: Invoice =
        serde_json::from_value(result.output.expect("an output")).expect("an invoice");
    assert_eq!(invoice, Invoice { total: 129.5, currency: "EUR".to_owned() });
}

/// given an answer that is not JSON, or JSON the schema refuses, when the run ends, then
/// result.error has code output_invalid and the model is not asked again
#[test]
fn an_invalid_answer_fails_the_run() {
    for (text, detail) in [
        ("The total is 129.50 EUR.", "not valid JSON"),
        (
            r#"{"total": "129.50", "currency": "EUR"}"#,
            "total must be a number and currency a string",
        ),
    ] {
        let output = OutputSchema::new(invoice_schema(), check_invoice);
        let turns = vec![say(&[text]), say(&[r#"{"total": 129.5, "currency": "EUR"}"#])];
        let (agent, model) = extractor(turns, output, 2);

        let run = agent.run("Extract the invoice.", RunOptions::default());
        let result = block_on(run.expect("the run starts").result());

        assert_eq!(result.stop_reason, None);
        assert_eq!(result.output, None);
        assert_eq!(
            serde_json::to_value(result.error).expect("JSON"),
            json!({
                "name": "LugosError",
                "message": format!("the answer is not valid output: {detail}"),
                "code": "output_invalid",
            })
        );
        assert_eq!(model.sent().len(), 1);
    }
}

/// given a schema library value that gives both a validator and its JSON Schema, when it is the
/// output, then its draft-2020-12 JSON Schema is sent and the output is typed from it
#[test]
fn a_serde_type_checks_the_answer() {
    // In Rust the caller's serde type is the validator: an answer is valid when it deserializes.
    let output = OutputSchema::of::<Invoice>(invoice_schema());
    let (agent, model) = extractor(vec![say(&[r#"{"total": 12, "currency": "USD"}"#])], output, 1);

    let result = block_on(agent.run("Extract.", RunOptions::default()).expect("starts").result());

    assert_eq!(model.sent()[0].response_format, ResponseFormat::Json { schema: invoice_schema() });
    assert_eq!(result.output, Some(json!({ "total": 12, "currency": "USD" })));
    let invoice: Invoice =
        serde_json::from_value(result.output.expect("an output")).expect("typed");
    assert_eq!(invoice, Invoice { total: 12.0, currency: "USD".to_owned() });
}
