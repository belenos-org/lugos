// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/conventions.test.ts
//!
//! FR-OT1 (ADR 0010, section 5): the spans of a traced run follow the vendored conventions
//! fixture of `semantic-conventions-genai` v0.1.0, recorded by the hand-written tracer.

mod support;

use lugos_core::{AgentEvent, Conversation, RunOptions};
use lugos_otel::{GEN_AI_SEMCONV, Prompt, Span, TraceOptions, traced_agent};
use lugos_testing::fixed_clock;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::conventions::{CHAT, ConventionSpan, EXECUTE_TOOL, INVOKE_AGENT, Mark, TAG};
use support::{
    MemoryConversations, Recorded, RecordingTracer, agent_over, collect, reply, tokens, tool,
};

const START: u64 = 1_764_662_400_123;
const STEP: u64 = 250;

/// Asserts the fixture's marks on `span`, whose set attributes must equal `values`.
fn follows(span: &Recorded, convention: &ConventionSpan, values: &Value) {
    assert_eq!(span.kind, convention.kind, "{}", span.name);
    for (name, _, mark) in convention.attributes {
        let expected = if *mark == Mark::Set { values[name].clone() } else { Value::Null };
        assert_eq!(span.attr(name), expected, "{} {name}", span.name);
    }
}

fn merged(base: &Value, extra: Value) -> Value {
    let mut all: Map<String, Value> = base.as_object().cloned().unwrap_or_default();
    all.extend(extra.as_object().cloned().unwrap_or_default());
    Value::Object(all)
}

/// FR-OT1: given the vendored fixture of semantic-conventions-genai v0.1.0 and tracedAgent(agent,
/// { tracer, clock }) with a model prov:mod, a conversation, a script whose step 1 calls a tool
/// and whose step 2 ends with text, when it runs, then the exported spans are invoke_agent, two
/// chat mod and one execute_tool with the fixture's kinds, the chat and tool spans children of the
/// agent span, each holding the fixture's required and set attributes with the run's values and
/// none it omits, the agent span lugos.run.id, times equal to the clock's readings as HrTime,
/// GEN_AI_SEMCONV 'v0.1.0', a model id without ':' giving both attributes the whole id, and the
/// agent span parented by the parent option's span or a root without it
#[test]
fn the_spans_follow_the_pinned_conventions() {
    assert_eq!(GEN_AI_SEMCONV, "v0.1.0");
    assert_eq!(TAG, GEN_AI_SEMCONV);

    let tracer = RecordingTracer::default();
    let turns = vec![
        reply(
            &[],
            &[("call-1", "lookup", "{\"q\":\"x\"}")],
            json!({ "inputTokens": 11, "outputTokens": 3 }),
        ),
        reply(&["Found ", "it."], &[], json!({ "inputTokens": 20, "outputTokens": 7 })),
    ];
    let mut options = TraceOptions::<(), _>::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(START, STEP)));
    options.prompt = Some(Prompt { name: "finder".to_owned(), version: "3".to_owned() });
    let agent =
        traced_agent(agent_over("reader", "prov:mod", turns, vec![tool("lookup")], 5), options);
    let mut run = RunOptions::default();
    let store = Arc::new(MemoryConversations::default());
    run.conversation = Some(Conversation::new(store, Some("conv-1".to_owned())));
    let events = collect(agent.run("Find it.", run).expect("the run starts"));
    // The traced agent reads its clock once per event it observes.
    let at = |kind: &str, nth: usize| {
        let types =
            events.iter().map(|event| serde_json::to_value(event).expect("JSON")["type"].clone());
        let index =
            types.enumerate().filter(|(_, each)| each == kind).nth(nth).expect("the event").0;
        START + index as u64 * STEP
    };
    let Some(AgentEvent::RunStarted { run_id, .. }) = events.first() else {
        panic!("no run.started")
    };

    let mut names: Vec<String> = tracer.spans().into_iter().map(|span| span.name).collect();
    names.sort();
    assert_eq!(names, ["chat mod", "chat mod", "execute_tool lookup", "invoke_agent reader"]);
    let root = tracer.only("invoke_agent reader");
    let chats = tracer.named("chat ");
    let tool_span = tracer.only("execute_tool lookup");
    assert_eq!(root.parent, None);
    for child in chats.iter().chain([&tool_span]) {
        assert_eq!(child.parent.as_ref(), Some(&root.id));
        assert_eq!(child.trace, root.trace);
    }

    let shared = json!({ "gen_ai.agent.name": "reader", "gen_ai.conversation.id": "conv-1" });
    follows(
        &root,
        &INVOKE_AGENT,
        &merged(&shared, json!({ "gen_ai.operation.name": "invoke_agent" })),
    );
    assert_eq!(root.attr("lugos.run.id"), json!(run_id));
    assert_eq!(root.attr("gen_ai.request.model"), "mod");
    assert_eq!(
        (root.attr("gen_ai.usage.input_tokens"), root.attr("gen_ai.usage.output_tokens")),
        (json!(31), json!(10))
    );
    let chat_values = merged(
        &shared,
        json!({
            "gen_ai.operation.name": "chat", "gen_ai.provider.name": "prov",
            "gen_ai.request.model": "mod", "gen_ai.request.stream": true,
            "gen_ai.prompt.name": "finder", "gen_ai.prompt.version": "3",
        }),
    );
    let (chat1, chat2) = (&chats[0], &chats[1]);
    for chat in [chat1, chat2] {
        follows(chat, &CHAT, &chat_values);
        assert_eq!(chat.attr("gen_ai.agent.name"), "reader");
    }
    assert_eq!(
        [
            chat1.attr("lugos.step"),
            chat1.attr("gen_ai.usage.input_tokens"),
            chat1.attr("gen_ai.usage.output_tokens")
        ],
        [json!(1), json!(11), json!(3)]
    );
    assert_eq!(
        [
            chat2.attr("lugos.step"),
            chat2.attr("gen_ai.usage.input_tokens"),
            chat2.attr("gen_ai.usage.output_tokens")
        ],
        [json!(2), json!(20), json!(7)]
    );
    assert_eq!(chat2.attr("gen_ai.response.time_to_first_chunk"), json!(STEP as f64 / 1000.0));
    let tool_values = json!({
        "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup", "gen_ai.tool.call.id": "call-1",
    });
    follows(&tool_span, &EXECUTE_TOOL, &merged(&shared, tool_values));
    assert_eq!(tool_span.attr("gen_ai.tool.type"), "function");

    assert_eq!((root.start, root.end), (at("run.started", 0), Some(at("run.finished", 0))));
    assert_eq!((chat1.start, chat1.end), (at("step.started", 0), Some(at("usage", 0))));
    assert_eq!((tool_span.start, tool_span.end), (at("tool.call", 0), Some(at("tool.result", 0))));
    assert_eq!((chat2.start, chat2.end), (at("step.started", 1), Some(at("usage", 1))));

    // A model id without ':' gives both attributes the whole id.
    let local = RecordingTracer::default();
    let plain =
        agent_over::<()>("reader", "local", vec![reply(&["Hi."], &[], tokens())], vec![], 5);
    collect(
        traced_agent(plain, TraceOptions::new(local.clone()))
            .run("Hello", RunOptions::default())
            .expect("starts"),
    );
    let local_chat = local.only("chat local");
    assert_eq!(
        (local_chat.attr("gen_ai.provider.name"), local_chat.attr("gen_ai.request.model")),
        (json!("local"), json!("local"))
    );

    // The parent option: the agent span is a child of the span its context holds.
    let nested = RecordingTracer::default();
    let (mut parent_span, parent) = nested.start_own("P");
    let mut options = TraceOptions::new(nested.clone());
    options.parent = Some(parent);
    let child =
        agent_over::<()>("reader", "prov:mod", vec![reply(&["Hi."], &[], tokens())], vec![], 5);
    collect(traced_agent(child, options).run("Hello", RunOptions::default()).expect("starts"));
    parent_span.end(0);
    let nested_root = nested.only("invoke_agent reader");
    let p = nested.only("P");
    assert_eq!(nested_root.parent, Some(p.id));
    assert_eq!(nested_root.trace, p.trace);
}
