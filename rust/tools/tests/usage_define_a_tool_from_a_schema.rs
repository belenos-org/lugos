// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/define-a-tool-from-a-schema.test.ts
//!
//! Task: define a tool from a schema, so the model sees its JSON Schema and only valid input runs.
//! Rust has no schema library in lugos: the JSON Schema is written as JSON, the check of the parsed
//! input is a function, and `execute` receives the input deserialized as the type it names. The
//! schema below is the one the event fixture's scenario writes by hand
//! (`scripts/conformance/scenarios/tools.ts`), so the run matches the fixture byte for byte.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, JsonSchema, ModelStreamPart, RunOptions, RunResult,
    ToolOutput, ToolResultKind, ToolSpec, define_agent,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// The input `execute` receives: `days` has a default, so the model may omit it.
#[derive(Debug, PartialEq, Deserialize)]
struct Trip {
    city: String,
    #[serde(default = "one_day")]
    days: i64,
}

fn one_day() -> i64 {
    1
}

fn trip_schema() -> JsonSchema {
    let schema = json!({
        "type": "object",
        "properties": { "city": { "type": "string" }, "days": { "type": "integer", "default": 1 } },
        "required": ["city"],
    });
    schema.as_object().cloned().expect("an object")
}

/// The check of the parsed input: a city that is a string, and days that default to 1.
fn trip_input() -> ToolInputSchema {
    ToolInputSchema::new(trip_schema(), |value| match value.get("city") {
        Some(Value::String(city)) => {
            Ok(json!({ "city": city, "days": value.get("days").cloned().unwrap_or(json!(1)) }))
        }
        _ => Err(vec!["city must be a string".to_owned()]),
    })
}

/// The tool, and the inputs its `execute` received, so each test builds its own.
fn plan_trip_tool() -> (Arc<dyn lugos_core::Tool>, Arc<Mutex<Vec<Trip>>>) {
    let received = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&received);
    let definition = ToolDefinition::new(
        "plan_trip",
        "Plan a trip to a city.",
        trip_input(),
        Effect::Read,
        move |trip: Trip, _ctx| {
            let text = format!("{} day(s) in {}", trip.days, trip.city);
            seen.lock().expect("unpoisoned").push(trip);
            futures::future::ready(Ok(ToolOutput::Value(json!(text)))).boxed()
        },
    );
    (define_tool(definition).expect("a valid tool"), received)
}

/// A scripted model that makes one tool call with `input`, then answers.
fn scripted_model(input: &str) -> Arc<FakeModel> {
    let turn = |parts: Value| -> Vec<ModelStreamPart> {
        serde_json::from_value(parts).expect("stream parts")
    };
    Arc::new(fake_model(vec![
        turn(json!([
            { "type": "tool-call", "callId": "call-1", "name": "plan_trip", "input": input },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Here is your plan." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]))
}

fn planner(model: Arc<FakeModel>, tool: Arc<dyn lugos_core::Tool>) -> lugos_core::Agent {
    let mut options = AgentOptions::default();
    options.name = "planner".to_owned();
    options.tools = vec![tool];
    options.clock = Some(Arc::new(fixed_clock(0, 1)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    define_agent(model, Budget::new(3), options).expect("a valid agent")
}

/// FR-TL1: given a tool defined from a zod schema with a defaulted field, when an agent runs it
/// with valid input, then the model sees its name, its description and the draft 2020-12 input
/// form where the default is optional, and execute receives the default
#[test]
fn the_model_sees_the_schema_and_execute_the_default() {
    let (plan_trip, received) = plan_trip_tool();
    let model = scripted_model("{\"city\":\"Lyon\"}");
    let agent = planner(model.clone(), Arc::clone(&plan_trip));

    let run = agent.run("Plan a trip to Lyon.", RunOptions::default()).expect("a run");
    let result = block_on(run.result());

    // The model receives the tool as written: its name, its description and its JSON Schema.
    let spec = ToolSpec {
        name: "plan_trip".to_owned(),
        description: "Plan a trip to a city.".to_owned(),
        input_schema: trip_schema(),
    };
    assert_eq!(model.requests()[0].tools, [spec]);
    assert_eq!(plan_trip.spec().input_schema["required"], json!(["city"]));
    assert_eq!(*received.lock().expect("unpoisoned"), [Trip { city: "Lyon".to_owned(), days: 1 }]);
    assert_eq!(result.output, Some(json!("Here is your plan.")));
}

/// FR-TL1: given a tool defined from a schema, when the model sends input of the wrong shape, then
/// the tool call returns an input_invalid error result to the model and execute never runs
#[test]
fn input_of_the_wrong_shape_is_input_invalid() {
    let (plan_trip, received) = plan_trip_tool();
    let agent = planner(scripted_model("{\"city\":3}"), plan_trip);

    let run = agent.run("Plan a trip to Lyon.", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.collect());
    let results: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();

    assert_eq!(results.len(), 1);
    assert_eq!(
        (results[0].kind, &results[0].output["code"]),
        (ToolResultKind::Error, &json!("input_invalid"))
    );
    assert!(received.lock().expect("unpoisoned").is_empty());
    let result = RunResult::from_events(&events);
    assert_eq!(result.stop_reason, Some(lugos_core::StopReason::End)); // the model reads the error and goes on
    // The run is the event fixture's (FR-LANG21), line by line.
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/define-a-tool-from-a-schema/wrong-shape.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    assert_eq!(lines, expected);
}

/// FR-TL6: given a tool defined from a typed schema, when its execute is written, then its input
/// has the type the schema infers and a wrong use fails type-checking
///
/// The input's type is the one `execute` names, deserialized from the checked input; a wrong use
/// is the `compile_fail` example of `define_tool`'s documentation.
#[test]
fn execute_receives_the_typed_input() {
    let definition = ToolDefinition::new(
        "typed",
        "Shows the typed input.",
        trip_input(),
        Effect::Read,
        |input: Trip, _ctx| {
            let Trip { city, days } = input;
            let (city, days): (String, i64) = (city, days);
            futures::future::ready(Ok(ToolOutput::Value(json!([city, days])))).boxed()
        },
    );
    let typed = define_tool(definition).expect("a valid tool");
    let input = typed.validate(json!({ "city": "Lyon" })).expect("valid input");
    let ctx =
        lugos_core::ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "r:1:0".to_owned());
    let output = block_on(typed.execute(input, ctx)).expect("a value");
    assert_eq!(output, ToolOutput::Value(json!(["Lyon", 1])));
}
