// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/prompt-and-usage.test.ts
//!
//! FR-RES27, FR-RES28 (ADR 0015, otel): the prompt attributes and the usage-detail counts of the
//! inference span, checked against the vendored fixtures of `semantic-conventions-genai` v0.1.0.

mod support;

use lugos_core::RunOptions;
use lugos_otel::{Prompt, TraceOptions, traced_agent};
use serde_json::{Value, json};
use support::conventions::{CHAT, Mark, USAGE_DETAILS};
use support::{Recorded, RecordingTracer, agent_over, collect, reply, tool};

const PROMPT_NAME: &str = "gen_ai.prompt.name";
const PROMPT_VERSION: &str = "gen_ai.prompt.version";

/// A run with two model calls and a tool call, traced with `prompt` when it is given: its chat
/// spans by step, its agent span and its tool span.
fn traced_run(prompt: Option<Prompt>, usages: [Value; 2]) -> (Vec<Recorded>, Recorded, Recorded) {
    let tracer = RecordingTracer::default();
    let [first, second] = usages;
    let turns =
        vec![reply(&[], &[("call-1", "lookup", "{}")], first), reply(&["Found it."], &[], second)];
    let mut options = TraceOptions::new(tracer.clone());
    options.prompt = prompt;
    let agent = traced_agent(
        agent_over::<()>("reader", "prov:mod", turns, vec![tool("lookup")], 5),
        options,
    );
    collect(agent.run("Find it.", RunOptions::default()).expect("the run starts"));
    (tracer.named("chat "), tracer.only("invoke_agent reader"), tracer.only("execute_tool lookup"))
}

fn default_usages() -> [Value; 2] {
    [
        json!({ "inputTokens": 11, "outputTokens": 3 }),
        json!({ "inputTokens": 20, "outputTokens": 7 }),
    ]
}

/// FR-RES27: given tracedAgent with prompt { name: 'triage', version: '7' }, then without it, on a
/// run with two model calls and a tool call, when the run is traced, then each chat span carries
/// gen_ai.prompt.name triage and gen_ai.prompt.version 7, the agent and tool spans carry neither,
/// without the option no span does, and the conventions fixture marks rows 82 and 83 of
/// client-inference.md set
#[test]
fn the_prompt_is_recorded_on_each_chat_span_only() {
    let marks: Vec<&(&str, u32, Mark)> = CHAT
        .attributes
        .iter()
        .filter(|(name, ..)| *name == PROMPT_NAME || *name == PROMPT_VERSION)
        .collect();
    assert_eq!(marks, [&(PROMPT_NAME, 82, Mark::Set), &(PROMPT_VERSION, 83, Mark::Set)]);
    assert_eq!(CHAT.file, "docs/gen-ai/client-inference.md");

    let prompt = Prompt { name: "triage".to_owned(), version: "7".to_owned() };
    let (chats, agent, tool) = traced_run(Some(prompt), default_usages());
    assert_eq!(chats.len(), 2);
    for chat in &chats {
        assert_eq!(
            (chat.attr(PROMPT_NAME), chat.attr(PROMPT_VERSION)),
            (json!("triage"), json!("7"))
        );
    }
    for span in [&agent, &tool] {
        assert_eq!((span.attr(PROMPT_NAME), span.attr(PROMPT_VERSION)), (Value::Null, Value::Null));
    }

    let (chats, agent, tool) = traced_run(None, default_usages());
    for span in chats.iter().chain([&agent, &tool]) {
        assert_eq!((span.attr(PROMPT_NAME), span.attr(PROMPT_VERSION)), (Value::Null, Value::Null));
    }
}

/// FR-RES28: given a run whose first model call reports cachedInputTokens 30,
/// cacheWriteInputTokens 0 and reasoningTokens 7 and whose second reports none, when it is traced,
/// then the first chat span carries gen_ai.usage.cache_read.input_tokens 30 and
/// gen_ai.usage.reasoning.output_tokens 7 and no cache_write (zero), the second none of the three,
/// the input and output token counts are unchanged, and the agent span carries only those two
/// usage attributes, the names coming from the v0.1.0 fixture
#[test]
fn the_non_zero_usage_details_are_recorded_on_their_chat_span() {
    let lines: Vec<u32> = USAGE_DETAILS.iter().map(|(_, line)| *line).collect();
    assert_eq!(lines, [106, 107, 113]);
    let [(cache_read, _), (cache_write, _), (reasoning, _)] = USAGE_DETAILS;

    let first = json!({
        "inputTokens": 40, "outputTokens": 12, "cachedInputTokens": 30,
        "cacheWriteInputTokens": 0, "reasoningTokens": 7,
    });
    let (chats, agent, _) =
        traced_run(None, [first, json!({ "inputTokens": 20, "outputTokens": 5 })]);
    let (first, second) = (&chats[0], &chats[1]);

    assert_eq!(first.attr(cache_read), 30);
    assert_eq!(first.attr(reasoning), 7);
    assert_eq!(first.attr(cache_write), Value::Null);
    for detail in [cache_read, cache_write, reasoning] {
        assert_eq!(second.attr(detail), Value::Null);
    }
    let counts = |span: &Recorded| {
        (span.attr("gen_ai.usage.input_tokens"), span.attr("gen_ai.usage.output_tokens"))
    };
    assert_eq!(counts(first), (json!(40), json!(12)));
    assert_eq!(counts(second), (json!(20), json!(5)));

    let usage_keys: Vec<&String> =
        agent.attributes.keys().filter(|key| key.starts_with("gen_ai.usage.")).collect();
    assert_eq!(usage_keys, ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"]);
    assert_eq!(counts(&agent), (json!(60), json!(17)));
}
