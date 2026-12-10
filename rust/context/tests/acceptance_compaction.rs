// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/acceptance/compaction.test.ts
//!
//! FR-CTX12 to FR-CTX14 (M13; ADR 0016, section 7): compaction replaces the head of the planned
//! messages, cut by whole chunks of steps, with the caller's summary in a user message, keeps
//! every tool call with its result, removes provider data from the tail, memoises summaries and
//! hands the summarizer's usage to the caller. `keep_steps` and `chunk_steps` are `u64` and the
//! memo is a required argument, so FR-CTX14's `chunkSteps: 1.5` and missing memo cannot be
//! written (divergence D-10); `keep_steps` 0 is still refused. `ErrorCode` is a closed enum, so
//! the throwing summarizer fails with one of its codes (`run_store_failed`).

mod support;

use futures::FutureExt;
use futures::future;
use lugos_context::{CompactionMemo, CompactionOptions, Summary, compaction};
use lugos_core::{
    AgentEvent, AssistantPart, ErrorCode, LugosError, Message, Middleware, ModelRequest,
    ModelStreamPart, PreparedRequest, ReportedUsage, RunOptions, RunResult, StepContext,
    StopReason, ToolPart, ToolResult, ToolResultKind, Usage,
};
use lugos_testing::{fake_model, seeded_random};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{Settings, agent, parts, run, stub, user};

/// Step `n` of a script: a reasoning record, then one tool call.
fn step(n: u64) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "provider-data", "source": "test", "data": { "thought": format!("step {n}") } },
        { "type": "tool-call", "callId": format!("c{n}"), "name": "lookup", "input": json!({ "n": n }).to_string() },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 2 } },
    ]))
}

fn script(steps: u64) -> Vec<Vec<ModelStreamPart>> {
    let mut turns: Vec<_> = (1..steps).map(step).collect();
    turns.push(parts(json!([
        { "type": "text-delta", "delta": "Found it." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 2 } },
    ])));
    turns
}

fn assistants(messages: &[Message]) -> usize {
    messages.iter().filter(|message| matches!(message, Message::Assistant { .. })).count()
}

fn without_provider_data(message: &Message) -> Message {
    match message {
        Message::Assistant { content } => Message::Assistant {
            content: content
                .iter()
                .filter(|part| !matches!(part, AssistantPart::ProviderData(_)))
                .cloned()
                .collect(),
        },
        other => other.clone(),
    }
}

struct Ran {
    requests: Vec<ModelRequest>,
    events: Vec<AgentEvent>,
    result: RunResult,
}

/// A run of `steps` steps of the researcher, with `middleware`.
fn researcher(steps: u64, middleware: Vec<Middleware>) -> Ran {
    let model = Arc::new(fake_model(script(steps)));
    let settings = Settings {
        name: "researcher".to_owned(),
        instructions: Some("Find the record.".to_owned()),
        middleware,
        max_steps: steps,
        ..Settings::default()
    };
    let agent = agent(
        model.clone(),
        vec![Arc::new(stub("lookup", "Looks up a record.", json!({})))],
        settings,
    );
    let (events, result) = run(&agent, "Find the order.", RunOptions::default());
    Ran { requests: model.requests(), events, result }
}

type Memo = Arc<Mutex<HashMap<String, String>>>;

/// Compaction with a true trigger, a fixed summary, keep 2 and chunk 3, changed by `tweak`.
fn compacting(memo: &Memo, tweak: impl FnOnce(&mut CompactionOptions)) -> Middleware {
    let summarize = |_, _| future::ready(Ok(Summary::new("summary"))).boxed();
    let memo: Arc<dyn CompactionMemo> = memo.clone();
    let mut options = CompactionOptions::new(|_: &_| true, summarize, 2, 3, memo);
    tweak(&mut options);
    compaction(options).expect("valid options")
}

fn summary(text: &str) -> Message {
    user(text)
}

/// FR-CTX12: given compaction with a trigger false for 4 steps then true, keepSteps 2, chunkSteps
/// 3, a counting summarize and a Map memo, assistant messages carrying provider data, then two
/// namespaces sharing one memo, when a run of 10 steps is made and then a second run with the
/// same memo and transcript, then the requests are unchanged while the trigger is false or the
/// head is empty, then [system, summary, …tail] with the head cut at floor((S − 2) / 3) × 3
/// units, no provider data in the tail, the summarizer called only when the head grows, the
/// prefix identical between moves, no summarizer call in the second run, and one summary per
/// namespace
#[test]
fn compaction_cuts_by_chunks_and_memoises() {
    let baseline = researcher(10, Vec::new()).requests;
    let heads: Arc<Mutex<Vec<Vec<Message>>>> = Arc::default();
    let memo = Memo::default();
    let counting = |memo: &Memo| {
        let heads = heads.clone();
        compacting(memo, move |options| {
            options.trigger = Arc::new(|view| assistants(view.messages) >= 4);
            options.summarize = Arc::new(move |head, _| {
                let mut heads = heads.lock().expect("unpoisoned");
                heads.push(head);
                future::ready(Ok(Summary::new(format!("summary {}", heads.len())))).boxed()
            });
        })
    };
    let ran = researcher(10, vec![counting(&memo)]);
    assert_eq!(ran.result.stop_reason, Some(StopReason::End));
    assert_eq!(ran.requests.len(), 10);

    for (index, request) in ran.requests.iter().enumerate() {
        let planned = &baseline[index].messages;
        let units = assistants(planned);
        let head = if units >= 2 { (units - 2) / 3 * 3 } else { 0 };
        if units < 4 || head == 0 {
            assert_eq!(&request.messages[..], &planned[..], "request {}", index + 1);
            continue;
        }
        let starts: Vec<usize> = planned
            .iter()
            .enumerate()
            .filter_map(|(at, message)| matches!(message, Message::Assistant { .. }).then_some(at))
            .collect();
        let text = if head == 3 { "summary 1" } else { "summary 2" };
        let mut expected = vec![planned[0].clone(), summary(text)];
        expected.extend(planned[starts[head]..].iter().map(without_provider_data));
        assert_eq!(&request.messages[..], &expected[..], "request {}", index + 1);
        assert_eq!(request.tools, baseline[index].tools);
    }
    // The summarizer receives the head without the system message, and runs when it grows.
    let seen = heads.lock().expect("unpoisoned").clone();
    assert_eq!(seen.iter().map(Vec::len).collect::<Vec<_>>(), [7, 13]);
    assert_eq!(seen[0][0], summary("Find the order."));
    assert!(!seen.iter().flatten().any(|message| matches!(message, Message::System { .. })));
    // Between two moves of the cut, each request starts with the previous one.
    for index in [6, 7, 9] {
        let previous = &ran.requests[index - 1].messages;
        assert_eq!(&ran.requests[index].messages[..previous.len()], &previous[..]);
    }

    // The same transcript with the same memo calls no summarizer.
    let again = researcher(10, vec![counting(&memo)]);
    assert_eq!(heads.lock().expect("unpoisoned").len(), 2);
    let messages = |ran: &Ran| ran.requests.iter().map(|r| r.messages.to_vec()).collect::<Vec<_>>();
    assert_eq!(messages(&again), messages(&ran));

    // Two namespaces sharing one memo get their own summaries.
    let shared = Memo::default();
    let named = |namespace: &str| {
        let text = format!("{namespace} summary");
        compacting(&shared, |options| {
            options.namespace = Some(namespace.to_owned());
            options.summarize =
                Arc::new(move |_, _| future::ready(Ok(Summary::new(text.clone()))).boxed());
        })
    };
    let first = researcher(6, vec![named("tickets")]);
    let second = researcher(6, vec![named("orders")]);
    assert_eq!(first.requests[5].messages[1], summary("tickets summary"));
    assert_eq!(second.requests[5].messages[1], summary("orders summary"));
    assert_eq!(shared.lock().expect("unpoisoned").len(), 2);
}

/// FR-CTX13: given 200 transcripts generated with seededRandom(1314), with zero to four tool
/// calls per step, provider data, guide feedback and conversation history, and random keepSteps
/// and chunkSteps, when compaction prepares each with a trigger always true, then every tool call
/// has its result after it and every result follows its call, the summary is a user message right
/// after the system message, no later message holds provider data, and the last assistant message
/// equals the transcript’s without its provider data
#[test]
fn compaction_keeps_tool_calls_with_their_results() {
    let mut random = seeded_random(1314);
    for index in 0..200 {
        let (keep_steps, chunk_steps) = (random.int(1, 4), random.int(1, 4));
        let mut messages = vec![Message::System { content: "Be brief.".to_owned() }];
        for turn in (1..=random.int(0, 2)).rev() {
            messages.push(user(&format!("history question {turn}")));
            messages.push(Message::Assistant {
                content: vec![AssistantPart::Text { text: format!("answer {turn}") }],
            });
        }
        messages.push(user("The task."));
        let steps = keep_steps + chunk_steps + random.int(0, 5);
        for n in 0..steps {
            let calls = random.int(0, 4);
            let mut content = Vec::new();
            if random.next_float() < 0.7 {
                content.push(
                    serde_json::from_value(json!({
                        "type": "provider-data", "source": "p", "data": { "step": n },
                    }))
                    .expect("a part"),
                );
            }
            if calls == 0 || random.next_float() < 0.5 {
                content.push(AssistantPart::Text { text: format!("step {n}") });
            }
            for call in 0..calls {
                content.push(serde_json::from_value(json!({
                    "type": "tool-call", "callId": format!("{n}.{call}"), "name": "t", "input": "{}",
                })).expect("a part"));
            }
            messages.push(Message::Assistant { content });
            if calls > 0 {
                let results = (0..calls).map(|call| {
                    ToolPart::ToolResult(ToolResult {
                        call_id: format!("{n}.{call}"),
                        name: "t".to_owned(),
                        kind: ToolResultKind::Value,
                        output: json!(format!("result {n}.{call}")),
                        content: None,
                    })
                });
                messages.push(Message::Tool { content: results.collect() });
            }
            if random.next_float() < 0.2 {
                messages.push(user(&format!("guide {n}")));
            }
        }

        let text = format!("summary {index}");
        let middleware = compacting(&Memo::default(), |options| {
            (options.keep_steps, options.chunk_steps) = (keep_steps as u64, chunk_steps as u64);
            options.summarize =
                Arc::new(move |_, _| future::ready(Ok(Summary::new(text.clone()))).boxed());
        });
        let ctx = StepContext::new(
            format!("run-{index}"),
            steps as u64 + 1,
            messages.clone().into(),
            Usage::default(),
            Arc::new(()),
        );
        let request = PreparedRequest { messages: messages.clone().into(), tools: Vec::new() };
        let hook = middleware.prepare_model.expect("a hook");
        let sent = futures::executor::block_on(hook(ctx, request)).expect("prepared").messages;
        let at = format!("case {index} (keepSteps {keep_steps}, chunkSteps {chunk_steps})");

        let (mut calls, mut results) = (HashMap::new(), HashMap::new());
        for (position, message) in sent.iter().enumerate() {
            match message {
                Message::Assistant { content } => {
                    for part in content {
                        if let AssistantPart::ToolCall(call) = part {
                            calls.insert(call.call_id.clone(), position);
                        }
                    }
                }
                Message::Tool { content } => {
                    for part in content {
                        if let ToolPart::ToolResult(result) = part {
                            results.insert(result.call_id.clone(), position);
                        }
                    }
                }
                _ => {}
            }
        }
        for (id, position) in &calls {
            assert!(results.get(id).is_some_and(|result| result > position), "{at}");
        }
        for (id, position) in &results {
            assert!(calls.get(id).is_some_and(|call| call < position), "{at}");
        }
        assert_eq!(sent[0], messages[0], "{at}");
        assert_eq!(sent[1], user(&format!("summary {index}")), "{at}");
        let later = sent[2..].iter().any(|message| match message {
            Message::Assistant { content } => {
                content.iter().any(|part| matches!(part, AssistantPart::ProviderData(_)))
            }
            _ => false,
        });
        assert!(!later, "{at}");
        let last = |list: &[Message]| {
            list.iter().rev().find(|message| matches!(message, Message::Assistant { .. })).cloned()
        };
        assert_eq!(last(&sent), last(&messages).as_ref().map(without_provider_data), "{at}");
    }
}

/// FR-CTX14: given a summarize that returns usage with an onUsage, the same without onUsage, a
/// memo hit, a summarize that throws, and keepSteps 0, chunkSteps 1.5 or no memo, when each runs
/// or is built, then onUsage receives the usage once with that step's hook context and no usage
/// event or RunResult.usage carries it, the run is unchanged without onUsage, a memo hit calls
/// neither, the throw ends the run with its error, and the invalid options throw
/// LugosConfigError
#[test]
fn compaction_hands_the_summarizers_usage_to_the_caller() {
    let reported: Arc<Mutex<Vec<(ReportedUsage, u64, String)>>> = Arc::default();
    let summarized: Arc<Mutex<Vec<(u64, String)>>> = Arc::default();
    let memo = Memo::default();
    let spent = ReportedUsage {
        input_tokens: Some(50),
        output_tokens: Some(10),
        ..ReportedUsage::default()
    };
    let options = |memo: &Memo, counted: bool| {
        let (summarized, reported) = (summarized.clone(), reported.clone());
        compacting(memo, move |options| {
            (options.keep_steps, options.chunk_steps) = (1, 1);
            options.summarize = Arc::new(move |_, ctx: StepContext| {
                summarized.lock().expect("unpoisoned").push((ctx.step, ctx.run_id.clone()));
                let mut summary = Summary::new("summary");
                summary.usage = Some(spent);
                future::ready(Ok(summary)).boxed()
            });
            if counted {
                options.on_usage = Some(Arc::new(move |usage, ctx| {
                    reported.lock().expect("unpoisoned").push((
                        usage,
                        ctx.step,
                        ctx.run_id.clone(),
                    ));
                }));
            }
        })
    };

    let counted = researcher(3, vec![options(&memo, true)]);
    let run_id = counted
        .events
        .iter()
        .find_map(|event| match event {
            AgentEvent::RunStarted { run_id, .. } => Some(run_id.clone()),
            _ => None,
        })
        .unwrap_or_default();
    assert_eq!(*reported.lock().expect("unpoisoned"), [(spent, 3, run_id.clone())]);
    let charged: Vec<Usage> = counted
        .events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect();
    let ten_two = Usage { input_tokens: 10, output_tokens: 2, ..Usage::default() };
    assert_eq!(charged, [ten_two, ten_two, ten_two]);
    assert_eq!(
        counted.result.usage,
        Usage { input_tokens: 30, output_tokens: 6, ..Usage::default() }
    );
    // The summarizer receives the hook context of that step too.
    assert_eq!(*summarized.lock().expect("unpoisoned"), [(3, run_id)]);

    // Without onUsage, the run is the same.
    let silent = researcher(3, vec![options(&Memo::default(), false)]);
    let strip = |requests: &[ModelRequest]| {
        requests.iter().map(|r| (r.messages.to_vec(), r.tools.clone())).collect::<Vec<_>>()
    };
    assert_eq!(strip(&silent.requests), strip(&counted.requests));
    assert_eq!(silent.result, counted.result);
    assert_eq!(summarized.lock().expect("unpoisoned").len(), 2);

    // A memo hit calls neither the summarizer nor onUsage.
    researcher(3, vec![options(&memo, true)]);
    assert_eq!(summarized.lock().expect("unpoisoned").len(), 2);
    assert_eq!(reported.lock().expect("unpoisoned").len(), 1);

    // A summarizer that fails ends the run with its error.
    let failing = compacting(&Memo::default(), |options| {
        (options.keep_steps, options.chunk_steps) = (1, 1);
        options.summarize = Arc::new(|_, _| {
            let error = LugosError::new(ErrorCode::RunStoreFailed, "the summarizer is down");
            future::ready(Err(error.into())).boxed()
        });
    });
    let failed = researcher(3, vec![failing]);
    let code = failed.result.error.as_ref().and_then(|error| error.code.clone());
    assert_eq!(code.as_deref(), Some("run_store_failed"));
    assert_eq!(failed.result.stop_reason, None);

    let valid = |keep_steps: u64, chunk_steps: u64| {
        let summarize = |_, _| future::ready(Ok(Summary::new("summary"))).boxed();
        let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        compaction::<()>(CompactionOptions::new(
            |_: &_| true,
            summarize,
            keep_steps,
            chunk_steps,
            memo,
        ))
    };
    assert!(valid(2, 3).is_ok());
    for (keep_steps, chunk_steps) in [(0, 3), (2, 0)] {
        let error = valid(keep_steps, chunk_steps).err().map(|error| error.code);
        assert_eq!(error, Some(ErrorCode::ConfigInvalid));
    }
}
