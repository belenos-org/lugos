// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/held-text.test.ts
//!
//! Held text (ADR 0007, section 2): no text reaches an event before `after_model` decides. A Rust
//! model call is aborted by dropping its stream (divergence D-3).

mod support;

use futures::executor::block_on;
use futures::future;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, Budget, Decision, FinishReason, Middleware, ModelPort,
    ModelRequest, ModelStreamPart, ReportedUsage, RunOptions, StopReason, StreamText, ToolCall,
    UnifiedFinishReason, define_agent,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{ScriptedModel, returning, settings, text};

/// A reply streamed in three deltas that calls `look`, with reported usage.
fn reply_calling(words: &[&str], call_id: &str) -> Vec<ModelStreamPart> {
    let mut parts: Vec<ModelStreamPart> = words
        .iter()
        .map(|delta| ModelStreamPart::TextDelta { delta: (*delta).to_owned() })
        .collect();
    parts.push(ModelStreamPart::ToolCall(ToolCall {
        call_id: call_id.to_owned(),
        name: "look".to_owned(),
        input: "{}".to_owned(),
    }));
    parts.push(finish(UnifiedFinishReason::ToolCalls));
    parts
}

fn finish(unified: UnifiedFinishReason) -> ModelStreamPart {
    ModelStreamPart::Finish {
        finish_reason: FinishReason { unified, raw: None },
        usage: Some(ReportedUsage {
            input_tokens: Some(9),
            output_tokens: Some(3),
            ..ReportedUsage::default()
        }),
    }
}

/// A middleware whose `after_model` decides `first` on the first reply, then proceeds.
fn once(first: Decision) -> Middleware {
    let consulted = AtomicUsize::new(0);
    let mut middleware = Middleware::default();
    middleware.after_model = Some(Arc::new(move |_, _| {
        let decision = if consulted.fetch_add(1, Ordering::SeqCst) == 0 {
            first.clone()
        } else {
            Decision::Proceed
        };
        future::ready(Ok(decision)).boxed()
    }));
    middleware
}

fn run_over(
    model: Arc<dyn ModelPort>,
    stream_text: Option<StreamText>,
    middleware: Vec<Middleware>,
    run_options: RunOptions,
) -> Vec<AgentEvent> {
    let mut look = returning::<()>("look", json!("seen"));
    look.spec.description = "Looks.".to_owned();
    let mut options = settings::<()>("holder");
    options.tools = vec![look.arc()];
    options.stream_text = stream_text;
    options.middleware = middleware;
    let agent = define_agent(model, Budget::new(4), options).expect("a valid agent");
    block_on(agent.run("Go.", run_options).expect("the run starts").collect())
}

/// The text deltas, as `(message_id, delta)`.
fn deltas(events: &[AgentEvent]) -> Vec<(String, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::TextDelta { message_id, delta } => {
                Some((message_id.clone(), delta.clone()))
            }
            _ => None,
        })
        .collect()
}

fn indexes_of(events: &[AgentEvent], kind: &str) -> Vec<usize> {
    events
        .iter()
        .enumerate()
        .filter(|(_, event)| json!(event)["type"] == kind)
        .map(|(at, _)| at)
        .collect()
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-HT1: given streamText: 'held', a reply in three deltas calling a tool that afterModel guides,
/// then a second reply in three deltas calling the tool, and the same agent with the default
/// streamText, when it runs, then with 'held' no text.delta carries the first reply's text and the
/// second reply's text comes as one text.delta with its messageId after its usage and before its
/// tool.call; with the default each delta comes as it arrives, before its usage
#[test]
fn held_text_after_guide() {
    let script = || {
        Arc::new(ScriptedModel::new(vec![
            reply_calling(&["Guided ", "reply ", "text."], "c1"),
            reply_calling(&["Kept ", "reply ", "text."], "c2"),
            text(&["Done."]),
        ]))
    };
    let guide = || once(Decision::Guide { feedback: "Look again.".to_owned() });

    let live = run_over(script(), None, vec![guide()], RunOptions::default());
    let live_usage = indexes_of(&live, "usage");
    let live_texts: Vec<String> = deltas(&live).into_iter().map(|(_, delta)| delta).collect();
    assert_eq!(live_texts, ["Guided ", "reply ", "text.", "Kept ", "reply ", "text.", "Done."]);
    let live_deltas = indexes_of(&live, "text.delta");
    for at in &live_deltas[..3] {
        assert!(*at < live_usage[0]);
    }
    for at in &live_deltas[3..6] {
        assert!(*at > live_usage[0] && *at < live_usage[1]);
    }
    let kept_id = deltas(&live)[3].0.clone();
    assert_ne!(kept_id, deltas(&live)[0].0);

    let held = run_over(script(), Some(StreamText::Held), vec![guide()], RunOptions::default());
    let held_deltas = deltas(&held);
    assert!(!held_deltas.iter().any(|(_, delta)| delta.contains("Guided")));
    let kept: Vec<&(String, String)> =
        held_deltas.iter().filter(|(_, delta)| delta.contains("Kept")).collect();
    assert_eq!(kept, [&(kept_id.clone(), "Kept reply text.".to_owned())]);
    let at = held
        .iter()
        .position(|event| {
            matches!(event, AgentEvent::TextDelta { delta, .. } if delta == "Kept reply text.")
        })
        .expect("the kept text");
    let usage = indexes_of(&held, "usage");
    assert!(at > usage[1]);
    assert!(at < indexes_of(&held, "tool.call")[0]);
    assert!(usage[0] < usage[1]);
    assert_eq!(
        held.last(),
        Some(&AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(json!("Done."))
        })
    );

    // The held run's events and result are the code fixture's (FR-LANG21).
    let mut lines: Vec<Value> = held.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": lugos_core::RunResult::from_events(&held) }));
    assert_eq!(lines, fixture("held-text/held-after-guide.jsonl"));
}

/// A model that streams a delta, fires the run's signal, then never streams again.
struct Stalling(Arc<AbortController>);

impl ModelPort for Stalling {
    fn id(&self) -> &str {
        "test:stalling"
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let controller = Arc::clone(&self.0);
        let first = stream::iter([ModelStreamPart::TextDelta { delta: "Hel".to_owned() }]);
        let rest = stream::once(async move {
            controller.abort();
            future::pending::<ModelStreamPart>().await
        });
        first.chain(rest).boxed()
    }
}

/// FR-HT2: given streamText: 'held', a reply that afterModel denies, a reply that ends with finish
/// reason length and an abort during a text stream, when each runs, then no text.delta is emitted
/// and the runs end with denied, run.error model_incomplete and aborted
#[test]
fn held_text_never_emitted_when_not_kept() {
    let denied_model = Arc::new(ScriptedModel::new(vec![text(&["No ", "way."])]));
    let denied = run_over(
        denied_model,
        Some(StreamText::Held),
        vec![once(Decision::Deny { reason: "refused".to_owned() })],
        RunOptions::default(),
    );
    assert!(deltas(&denied).is_empty());
    assert_eq!(
        denied.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Denied, output: None })
    );

    let cut = vec![
        ModelStreamPart::TextDelta { delta: "Cut ".to_owned() },
        ModelStreamPart::TextDelta { delta: "short".to_owned() },
        finish(UnifiedFinishReason::Length),
    ];
    let incomplete = run_over(
        Arc::new(ScriptedModel::new(vec![cut])),
        Some(StreamText::Held),
        vec![],
        RunOptions::default(),
    );
    assert!(deltas(&incomplete).is_empty());
    let Some(AgentEvent::RunError { error }) = incomplete.last() else { panic!("not a run.error") };
    assert_eq!(error.code.as_deref(), Some("model_incomplete"));

    let controller = Arc::new(AbortController::new());
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let aborted = run_over(
        Arc::new(Stalling(Arc::clone(&controller))),
        Some(StreamText::Held),
        vec![],
        run_options,
    );
    assert!(deltas(&aborted).is_empty());
    assert_eq!(
        aborted.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Aborted, output: None })
    );
}
