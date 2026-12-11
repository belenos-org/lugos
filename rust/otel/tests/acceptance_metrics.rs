// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/metrics.test.ts
//!
//! FR-GOV21 to FR-GOV23 (ADR 0017, section 8): the GenAI metrics of `v0.1.0`, recorded through the
//! caller's meter by a second fold over the events that the spans already fold.

mod support;

use lugos_core::{
    AgentEvent, AgentOptions, Approvals, Conversation, OutputSchema, PartialUsage, RunOptions,
    StreamText, ToolError, ToolErrorCode, ToolOutput,
};
use lugos_otel::{MetricAttributes, TraceOptions, TracedAgent, traced_agent};
use lugos_testing::{fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Created, Measured, MemoryConversations, RecordingMeter, RecordingTracer, agent_over,
    agent_with, approved, collect, reply, tokens, tool, turn, with,
};

const M: &str = "gen_ai.client.inference.";
const SECONDS: [f64; 14] =
    [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92];
const TOKENS: [f64; 14] = [
    1.0,
    4.0,
    16.0,
    64.0,
    256.0,
    1024.0,
    4096.0,
    16384.0,
    65536.0,
    262_144.0,
    1_048_576.0,
    4_194_304.0,
    16_777_216.0,
    67_108_864.0,
];
const AGENT_SECONDS: [f64; 20] = [
    0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6, 900.0, 1800.0,
    3600.0, 7200.0, 14400.0, 43200.0, 86400.0,
];
const CALLS: [f64; 8] = [1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 64.0, 128.0];

/// The 14 instruments of ADR 0017, section 8, as `v0.1.0` defines them (`docs/gen-ai/`, the line
/// of each definition): name, unit and bucket advice, none for a counter.
fn instruments() -> Vec<(&'static str, &'static str, Option<&'static [f64]>)> {
    vec![
        ("gen_ai.client.inference.duration", "s", Some(&SECONDS)), // client-inference.md:524
        ("gen_ai.client.inference.time_to_first_chunk", "s", Some(&SECONDS)), // :661
        ("gen_ai.client.inference.time_per_output_chunk", "s", Some(&SECONDS)), // :786
        ("gen_ai.client.inference.operation.input_tokens", "{token}", Some(&TOKENS)), // gen-ai-token-metrics.md:819
        ("gen_ai.client.inference.operation.output_tokens", "{token}", Some(&TOKENS)), // :960
        ("gen_ai.client.inference.usage.input_tokens", "{token}", None),              // :111
        ("gen_ai.client.inference.usage.output_tokens", "{token}", None),             // :258
        ("gen_ai.client.inference.usage.cache_read.input_tokens", "{token}", None),   // :405
        ("gen_ai.client.inference.usage.cache_write.input_tokens", "{token}", None),  // :550
        ("gen_ai.client.inference.usage.reasoning.output_tokens", "{token}", None),   // :695
        ("gen_ai.invoke_agent.duration", "s", Some(&AGENT_SECONDS)), // gen-ai-metrics.md:612
        ("gen_ai.invoke_agent.inference_calls", "{inference_call}", Some(&CALLS)), // :716
        ("gen_ai.invoke_agent.tool_calls", "{tool_call}", Some(&CALLS)), // :809
        ("gen_ai.execute_tool.duration", "s", Some(&SECONDS)),       // execute-tool.md:917
    ]
}

fn attributes(pairs: &[(&str, &str)]) -> MetricAttributes {
    pairs.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect()
}

fn inference(extra: &[(&str, &str)]) -> MetricAttributes {
    let mut set = attributes(&[
        ("gen_ai.operation.name", "chat"),
        ("gen_ai.provider.name", "prov"),
        ("gen_ai.request.model", "mod"),
    ]);
    set.extend(attributes(extra));
    set
}

fn agent_set(extra: &[(&str, &str)]) -> MetricAttributes {
    let mut set = attributes(&[
        ("gen_ai.operation.name", "invoke_agent"),
        ("gen_ai.agent.name", "reader"),
        ("gen_ai.request.model", "mod"),
    ]);
    set.extend(attributes(extra));
    set
}

fn measured(name: &str, value: f64, attributes: MetricAttributes) -> Measured {
    Measured { name: name.to_owned(), value, attributes }
}

/// Options with `tracer`, `meter` when given, and a clock that moves one millisecond per read.
fn ticking(
    tracer: &RecordingTracer,
    meter: Option<&RecordingMeter>,
) -> TraceOptions<(), RecordingTracer> {
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(1_000, 1)));
    options.meter = meter.map(|meter| Arc::new(meter.clone()) as Arc<dyn lugos_otel::Meter>);
    options
}

/// The spans as data, in the order they ended.
fn shape(tracer: &RecordingTracer) -> Vec<Value> {
    tracer.finished().iter().map(support::Recorded::json).collect()
}

/// FR-GOV21: given a hand-written Meter, when tracedAgent(agent, { tracer, meter }) is called then
/// two runs are made, and the same runs are traced without meter, then the 14 instruments of
/// v0.1.0 are created once at the call with their names, kinds, units and bucket advice, the runs
/// create none, and the spans deep-equal those traced without meter
#[test]
fn the_instruments_are_created_once_and_leave_the_spans_unchanged() {
    let scripted = || {
        let turns = vec![
            reply(&["Hi"], &[("c1", "lookup", "{}")], tokens()),
            reply(&["Done."], &[], tokens()),
            reply(&["Again."], &[], tokens()),
        ];
        agent_over("reader", "prov:mod", turns, vec![tool("lookup")], 5)
    };
    let meter = RecordingMeter::default();
    let with_meter = RecordingTracer::default();
    let agent = traced_agent(scripted(), ticking(&with_meter, Some(&meter)));
    let mut expected: Vec<Created> = instruments()
        .into_iter()
        .map(|(name, unit, buckets)| Created {
            name: name.to_owned(),
            kind: if buckets.is_some() { "histogram" } else { "counter" },
            unit: unit.to_owned(),
            buckets: buckets.map(<[f64]>::to_vec),
        })
        .collect();
    expected.sort_by(|a, b| a.name.cmp(&b.name));
    let mut created = meter.created();
    created.sort_by(|a, b| a.name.cmp(&b.name));
    assert_eq!(created, expected);

    for input in ["First", "Second"] {
        collect(agent.run(input, RunOptions::default()).expect("the run starts"));
    }
    assert_eq!(meter.created().len(), 14);
    assert!(!meter.measured().is_empty());

    let without_meter = RecordingTracer::default();
    let plain = traced_agent(scripted(), ticking(&without_meter, None));
    for input in ["First", "Second"] {
        collect(plain.run(input, RunOptions::default()).expect("the run starts"));
    }
    assert_eq!(shape(&without_meter), shape(&with_meter));
}

/// A metered, ticking traced run of `agent` on `input`, with its spans.
fn metered(agent: lugos_core::Agent) -> (RecordingMeter, RecordingTracer, Vec<AgentEvent>) {
    let (meter, tracer) = (RecordingMeter::default(), RecordingTracer::default());
    let traced = traced_agent(agent, ticking(&tracer, Some(&meter)));
    let events = collect(traced.run("Hi", RunOptions::default()).expect("the run starts"));
    (meter, tracer, events)
}

/// The values of the operation token histograms and the input token counter.
fn token_values(meter: &RecordingMeter) -> Vec<Vec<f64>> {
    ["operation.input_tokens", "operation.output_tokens", "usage.input_tokens"]
        .iter()
        .map(|name| meter.values(&format!("{M}{name}")))
        .collect()
}

/// FR-GOV22: given the fake Meter, a clock that moves one millisecond per read, a model whose
/// first step streams two deltas with exact usage and whose second step is estimated and calls a
/// tool that reports usage, an agent with held text and a model call that fails with a provider
/// error, when the runs are traced with meter, then the inference instruments follow the chat
/// spans, only exact usage is measured, and each measurement's attribute keys are exactly the
/// inference set
#[test]
fn the_inference_instruments_follow_the_chat_spans() {
    let usage = json!({
        "inputTokens": 100, "outputTokens": 20, "cachedInputTokens": 30,
        "cacheWriteInputTokens": 5, "reasoningTokens": 7,
    });
    let reporting = with("lookup", |ctx| {
        let mut usage = PartialUsage::default();
        (usage.input_tokens, usage.output_tokens) = (Some(900), Some(90));
        ctx.report_usage(usage);
        ToolOutput::Value(json!({ "ok": true }))
    });
    let turns = vec![
        reply(&["Look", "ing."], &[("c1", "note", "{}")], usage),
        // No input count: the core charges a worst case, marked estimated.
        reply(&[], &[("c2", "lookup", "{}")], json!({ "outputTokens": 4 })),
        reply(&[], &[], json!({})),
    ];
    let (meter, tracer, _) =
        metered(agent_over("reader", "prov:mod", turns, vec![tool("note"), reporting], 5));
    let chats = tracer.named("chat ");
    assert_eq!(chats.len(), 3);

    let seconds: Vec<f64> = chats.iter().map(support::Recorded::seconds).collect();
    assert_eq!(meter.values(&format!("{M}duration")), seconds);
    let first_chunk = chats[0].attr("gen_ai.response.time_to_first_chunk").as_f64();
    assert_eq!(
        meter.values(&format!("{M}time_to_first_chunk")),
        [first_chunk.expect("a chunk time")]
    );
    assert_eq!(meter.values(&format!("{M}time_per_output_chunk")), [0.001]);
    assert_eq!(meter.values(&format!("{M}operation.input_tokens")), [100.0]);
    assert_eq!(meter.values(&format!("{M}operation.output_tokens")), [20.0]);
    for (name, value) in [
        ("usage.input_tokens", 100.0),
        ("usage.output_tokens", 20.0),
        ("usage.cache_read.input_tokens", 30.0),
        ("usage.cache_write.input_tokens", 5.0),
    ] {
        let name = format!("{M}{name}");
        let unknown = inference(&[("gen_ai.token.modality", "unknown")]);
        assert_eq!(meter.of(&name), [measured(&name, value, unknown)]);
    }
    let reasoning = format!("{M}usage.reasoning.output_tokens");
    assert_eq!(meter.of(&reasoning), [measured(&reasoning, 7.0, inference(&[]))]);
    for each in meter.measured() {
        if each.name.starts_with(M) && !each.name.starts_with(&format!("{M}usage.")) {
            assert_eq!(each.attributes, inference(&[]), "{}", each.name);
        }
    }

    // Held text: its deltas come after the chat span ended, so no chunk time is recorded.
    let holding = agent_with(
        "reader",
        "prov:mod",
        vec![reply(&["Hel", "lo"], &[], tokens())],
        5,
        |options| {
            options.stream_text = Some(StreamText::Held);
        },
    );
    let (held, held_tracer, events) = metered(holding);
    let deltas: Vec<&str> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::TextDelta { delta, .. } => Some(delta.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(deltas, ["Hello"]);
    assert!(held.of(&format!("{M}time_to_first_chunk")).is_empty());
    assert!(held.of(&format!("{M}time_per_output_chunk")).is_empty());
    assert_eq!(held.values(&format!("{M}duration")), [held_tracer.only("chat mod").seconds()]);

    // A failed model call: its duration carries error.type, and no token is measured.
    let error = json!([{ "type": "error", "error": { "name": "LugosError", "code": "provider_unavailable", "message": "down" } }]);
    let (failed, failed_tracer, _) =
        metered(agent_over("reader", "prov:mod", vec![turn(error)], vec![], 5));
    let duration = format!("{M}duration");
    let seconds = failed_tracer.only("chat mod").seconds();
    let failure = inference(&[("error.type", "provider_unavailable")]);
    assert_eq!(failed.of(&duration), [measured(&duration, seconds, failure)]);
    let chat = failed_tracer.only("chat mod");
    assert_eq!(chat.attr("error.type"), "provider_unavailable");
    assert!(chat.error);
    assert!(
        failed
            .measured()
            .iter()
            .all(|each| !(each.name.starts_with(M) && each.name.contains("token")))
    );

    // A complete reply with exact usage, then a run-level failure: a reply that calls no tool in
    // tool-only mode (tool_call_missing), an answer that is not JSON (output_invalid). The model
    // call succeeded, as its span says: its tokens are measured and its duration has no error.
    let exact = json!({ "inputTokens": 100, "outputTokens": 20 });
    let scripted = |text: &str| vec![reply(&[text], &[], exact.clone())];
    let ending = |options: &mut AgentOptions| {
        options.tools = vec![tool("done")];
        options.end_on = Some("done".to_owned());
    };
    let checked = |options: &mut AgentOptions| {
        let schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
        options.output = Some(OutputSchema::new(schema, Ok));
    };
    for (agent, code) in [
        (agent_with("reader", "prov:mod", scripted("No tool."), 5, ending), "tool_call_missing"),
        (agent_with("reader", "prov:mod", scripted("Not JSON."), 5, checked), "output_invalid"),
    ] {
        let (ran, _, events) = metered(agent);
        let last = serde_json::to_value(events.last()).expect("JSON");
        assert_eq!((&last["type"], &last["error"]["code"]), (&json!("run.error"), &json!(code)));
        let sets: Vec<MetricAttributes> =
            ran.of(&format!("{M}duration")).into_iter().map(|each| each.attributes).collect();
        assert_eq!(sets, [inference(&[])]);
        assert_eq!(token_values(&ran), [[100.0], [20.0], [100.0]]);
    }

    // An incomplete reply with exact usage: the model call failed (model_incomplete on its
    // duration), and the tokens the provider counted are measured.
    let cut_short = turn(json!([
        { "type": "text-delta", "delta": "Hal" },
        { "type": "finish", "finishReason": { "unified": "length" }, "usage": exact },
    ]));
    let (incomplete, _, _) = metered(agent_over("reader", "prov:mod", vec![cut_short], vec![], 5));
    let sets: Vec<MetricAttributes> =
        incomplete.of(&format!("{M}duration")).into_iter().map(|each| each.attributes).collect();
    assert_eq!(sets, [inference(&[("error.type", "model_incomplete")])]);
    assert_eq!(token_values(&incomplete), [[100.0], [20.0], [100.0]]);
}

/// FR-GOV23: given the fake Meter, a run of two steps and three tool calls one ending with an
/// error result, a run ending with run.error, a run interrupted on an approved write tool and
/// resumed, and run attributes, a conversation id and a run id holding markers, when the runs are
/// traced with meter, then the agent and tool instruments follow the agent and tool spans and no
/// measurement holds a marker
#[test]
fn the_agent_and_tool_instruments_follow_their_spans() {
    let (meter, tracer) = (RecordingMeter::default(), RecordingTracer::default());
    let options = |tracer: &RecordingTracer, meter: &RecordingMeter| {
        let mut options = ticking(tracer, Some(meter));
        options.run_attributes = Some(Arc::new(|_| {
            json!({ "app.tenant": "MARKER-attr" }).as_object().cloned().unwrap_or_default()
        }));
        options
    };
    let failing =
        with("fail", |_| ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, "broken")));
    let calls = [("c1", "first", "{}"), ("c2", "second", "{}"), ("c3", "fail", "{}")];
    let turns = vec![reply(&[], &calls, tokens()), reply(&["Done."], &[], tokens())];
    let three = agent_with("reader", "prov:mod", turns, 5, |agent| {
        agent.tools = vec![tool("first"), tool("second"), failing];
        agent.ids = Some(Arc::new(sequential_ids("MARKER-run-")));
    });
    let mut run_options = RunOptions::default();
    let store = Arc::new(MemoryConversations::default());
    run_options.conversation = Some(Conversation::new(store, Some("MARKER-conv".to_owned())));
    let traced = traced_agent(three, options(&tracer, &meter));
    collect(traced.run("Go", run_options).expect("the run starts"));
    let agent_span = tracer.only("invoke_agent reader");
    let name = "gen_ai.invoke_agent.duration";
    assert_eq!(meter.of(name), [measured(name, agent_span.seconds(), agent_set(&[]))]);
    let name = "gen_ai.invoke_agent.inference_calls";
    assert_eq!(meter.of(name), [measured(name, 2.0, agent_set(&[]))]);
    let name = "gen_ai.invoke_agent.tool_calls";
    assert_eq!(meter.of(name), [measured(name, 3.0, agent_set(&[]))]);
    let name = "gen_ai.execute_tool.duration";
    let expected: Vec<Measured> = ["first", "second", "fail"]
        .iter()
        .map(|tool| {
            let mut set =
                attributes(&[("gen_ai.tool.name", tool), ("gen_ai.agent.name", "reader")]);
            if *tool == "fail" {
                set.extend(attributes(&[("error.type", "tool_failed")]));
            }
            measured(name, tracer.only(&format!("execute_tool {tool}")).seconds(), set)
        })
        .collect();
    assert_eq!(meter.of(name), expected);

    // A run that ends with run.error: a model stream cut before its finish.
    let broken = turn(json!([{ "type": "text-delta", "delta": "Half" }]));
    let (cut, cut_tracer, _) = metered(agent_over("reader", "prov:mod", vec![broken], vec![], 5));
    let name = "gen_ai.invoke_agent.duration";
    let seconds = cut_tracer.only("invoke_agent reader").seconds();
    let failure = agent_set(&[("error.type", "model_incomplete")]);
    assert_eq!(cut.of(name), [measured(name, seconds, failure)]);

    // A run paused on a write tool, then resumed approved: the resumed execution counts the
    // approved call in tool_calls and records no duration for it (its span is zero-length).
    let paused = RecordingMeter::default();
    let publisher = |turns: Vec<Vec<lugos_core::ModelStreamPart>>| -> TracedAgent<_, (), _> {
        let agent = agent_with("reader", "prov:mod", turns, 5, |agent| {
            agent.tools = vec![approved("publish")];
            agent.ids = Some(Arc::new(sequential_ids("MARKER-run-")));
        });
        traced_agent(agent, options(&RecordingTracer::default(), &paused))
    };
    let calling = vec![reply(&[], &[("p1", "publish", "{}")], tokens())];
    let events = collect(publisher(calling).run("Publish", RunOptions::default()).expect("starts"));
    let Some(AgentEvent::Interrupt { request, state }) =
        events.into_iter().find(|event| matches!(event, AgentEvent::Interrupt { .. }))
    else {
        panic!("the run did not pause")
    };
    let before = paused.measured().len();
    let approvals: Approvals =
        serde_json::from_value(json!({ request.request_id.clone(): { "answer": "approved" } }))
            .expect("approvals");
    let answering = publisher(vec![reply(&["Published."], &[], tokens())]);
    collect(answering.resume(&state, approvals, RunOptions::default()).expect("resumes"));
    let resumed: Vec<Measured> = paused.measured().split_off(before);
    let tool_calls: Vec<&Measured> =
        resumed.iter().filter(|each| each.name == "gen_ai.invoke_agent.tool_calls").collect();
    assert_eq!(tool_calls, [&measured("gen_ai.invoke_agent.tool_calls", 1.0, agent_set(&[]))]);
    assert!(resumed.iter().all(|each| each.name != "gen_ai.execute_tool.duration"));

    let all = [meter.measured(), cut.measured(), paused.measured()].concat();
    assert!(!format!("{all:?}").contains("MARKER"));
}
