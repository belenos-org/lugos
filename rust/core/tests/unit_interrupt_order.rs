// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/unit/interrupt-order.test.ts
//!
//! The order of a batch's interrupts (M16, ADR 0020 §2 as amended in T2): the requests raised
//! while the tools run are listed in tool-call order with the ids drawn for them in draw order,
//! whatever the order in which the tool calls settle; a `before_tool` request still comes first.
//! The reference's `core/test/unit/interrupt-order.test.ts`, written during the pin window
//! (FR-FU5).

mod support;

use futures::FutureExt;
use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::StreamExt;
use lugos_core::{
    AgentEvent, Approvals, BoxError, Budget, Decision, Effect, Elicitation, Middleware, RunOptions,
    RunResult, SerializedRunState, Tool, ToolContext, ToolElicitation, ToolOutput, ToolSpec,
    define_agent,
};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::task::{Poll, Waker};
use support::{ScriptedModel, object, settings, text_turn, tool_turn};

/// The gates of the calls that wait, by batch index, and the waker of the test that waits for
/// them.
type Held = (BTreeMap<usize, oneshot::Sender<()>>, Option<Waker>);

/// Gates held by the tool calls until the test opens them, by batch index.
#[derive(Default)]
struct Gates {
    opened: bool,
    held: Mutex<Held>,
}

impl Gates {
    /// Holds the call at `at` until the test opens its gate.
    fn wait(&self, at: usize) -> BoxFuture<'static, ()> {
        if self.opened {
            return future::ready(()).boxed();
        }
        let (open, opened) = oneshot::channel();
        let mut held = self.held.lock().expect("unpoisoned");
        held.0.insert(at, open);
        if let Some(waker) = held.1.take() {
            waker.wake();
        }
        opened.map(|_| ()).boxed()
    }

    /// Resolves once `count` tool calls wait at their gate.
    async fn holding(&self, count: usize) {
        future::poll_fn(|cx| {
            let mut held = self.held.lock().expect("unpoisoned");
            if held.0.len() >= count {
                return Poll::Ready(());
            }
            held.1 = Some(cx.waker().clone());
            Poll::Pending
        })
        .await;
    }

    /// Lets the call at `at` go on.
    fn open(&self, at: usize) {
        if let Some(open) = self.held.lock().expect("unpoisoned").0.remove(&at) {
            let _ = open.send(());
        }
    }
}

/// Lets the other futures of the test run once.
async fn yield_now() {
    let mut yielded = false;
    future::poll_fn(|cx| {
        if yielded {
            return Poll::Ready(());
        }
        yielded = true;
        cx.waker().wake_by_ref();
        Poll::Pending
    })
    .await;
}

fn index_of(input: &Value) -> usize {
    input["at"].as_u64().and_then(|at| usize::try_from(at).ok()).unwrap_or(usize::MAX)
}

fn form() -> Elicitation {
    Elicitation {
        message: "Which edition?".to_owned(),
        requested_schema: object(
            json!({ "type": "object", "properties": { "edition": { "type": "integer" } } }),
        ),
    }
}

/// `approve` needs approval, `ask` returns an ask until answered, `look` returns a value.
struct Gated {
    name: &'static str,
    gates: Arc<Gates>,
}

impl Tool for Gated {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.name.to_owned(),
            description: "Works.".to_owned(),
            input_schema: object(json!({ "type": "object" })),
        }
    }

    fn effect(&self) -> Effect {
        if self.name == "approve" { Effect::Write } else { Effect::Read }
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        _ctx: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        if self.name != "approve" {
            return future::ready(Ok(false)).boxed();
        }
        self.gates.wait(index_of(input)).map(|()| Ok(true)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let output = match self.name {
            "approve" => return future::ready(Ok(ToolOutput::Value(json!("approved")))).boxed(),
            "ask" => match ctx.answer {
                None => {
                    ToolOutput::Elicitation(ToolElicitation { elicitation: form(), carry: None })
                }
                Some(answer) => ToolOutput::Value(json!({ "answered": answer })),
            },
            _ => ToolOutput::Value(json!("seen")),
        };
        self.gates.wait(index_of(&input)).map(move |()| Ok(output)).boxed()
    }
}

fn tools(gates: &Arc<Gates>) -> Vec<Arc<dyn Tool>> {
    ["approve", "ask", "look"]
        .into_iter()
        .map(|name| Arc::new(Gated { name, gates: Arc::clone(gates) }) as Arc<dyn Tool>)
        .collect()
}

fn batch_of(names: &[&str]) -> Vec<lugos_core::ModelStreamPart> {
    let calls: Vec<(String, String, String)> = names
        .iter()
        .enumerate()
        .map(|(at, name)| (format!("c{at}"), (*name).to_owned(), format!(r#"{{"at":{at}}}"#)))
        .collect();
    let calls: Vec<(&str, &str, &str)> = calls
        .iter()
        .map(|(id, name, input)| (id.as_str(), name.as_str(), input.as_str()))
        .collect();
    tool_turn(&calls)
}

fn permutations(items: &[usize]) -> Vec<Vec<usize>> {
    if items.is_empty() {
        return vec![Vec::new()];
    }
    items
        .iter()
        .flat_map(|&item| {
            let rest: Vec<usize> = items.iter().copied().filter(|&other| other != item).collect();
            permutations(&rest).into_iter().map(move |mut tail| {
                tail.insert(0, item);
                tail
            })
        })
        .collect()
}

/// Runs the batch, its gated tool calls settling in `order`, until the run interrupts.
fn interrupted(
    names: &[&str],
    order: &[usize],
    middleware: Vec<Middleware>,
) -> (Vec<AgentEvent>, Option<SerializedRunState>) {
    let groups: Vec<Vec<usize>> = order.iter().map(|&at| vec![at]).collect();
    interrupted_in_groups(names, &groups, middleware)
}

/// Runs the batch until the run interrupts, each group of `groups` opening its gates at once, so
/// its tool calls settle together.
fn interrupted_in_groups(
    names: &[&str],
    groups: &[Vec<usize>],
    middleware: Vec<Middleware>,
) -> (Vec<AgentEvent>, Option<SerializedRunState>) {
    let gates = Arc::new(Gates::default());
    let mut options = settings::<()>("a");
    options.tools = tools(&gates);
    options.middleware = middleware;
    let model = Arc::new(ScriptedModel::new(vec![batch_of(names)]));
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let mut run = agent.run("Go", RunOptions::default()).expect("the run starts");
    block_on(async {
        let open = async {
            gates.holding(groups.iter().map(Vec::len).sum()).await;
            for group in groups {
                for &at in group {
                    gates.open(at);
                }
                for _ in 0..10 {
                    yield_now().await;
                }
            }
        };
        let (events, ()) = future::join((&mut run).collect::<Vec<AgentEvent>>(), open).await;
        (events, run.result().await.state)
    })
}

/// The tool call id and request id of each `interrupt` event.
fn asked(events: &[AgentEvent]) -> Vec<(String, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, .. } => Some((
                request.call.as_ref().map(|call| call.call_id.clone()).unwrap_or_default(),
                request.request_id.clone(),
            )),
            _ => None,
        })
        .collect()
}

/// Resumes an interrupted run, answering every request approved, with content for an ask.
fn resumed(state: &SerializedRunState) -> Vec<AgentEvent> {
    let mut answers = Map::new();
    for request in &state.approvals {
        let answer = if request.elicitation.is_some() {
            json!({ "answer": "approved", "content": { "edition": 2 } })
        } else {
            json!({ "answer": "approved" })
        };
        answers.insert(request.request_id.clone(), answer);
    }
    let approvals: Approvals = serde_json::from_value(Value::Object(answers)).expect("approvals");
    let mut options = settings::<()>("a");
    options.tools = tools(&Arc::new(Gates { opened: true, ..Gates::default() }));
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["Done."], 10, 5)]));
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let run = agent.resume(state, approvals, RunOptions::default()).expect("resumes");
    block_on(run.collect())
}

/// The lines of an event fixture after its header: `two-requests-in-one-batch` (FR-FU17) or
/// `two-asks-in-one-batch` (lugos-u48), by its path under the repository.
fn fixture_lines(path: &str) -> Vec<Value> {
    let path = format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"));
    let fixture = std::fs::read_to_string(path).expect("the fixture is readable");
    fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-FU3: given a batch of three tool calls whose calls 0 and 2 raise a request while the tools
/// run (two needsApproval tools, two returned asks, a needsApproval on call 0 and a returned ask
/// on call 2), each settling in every one of the six completion orders through gated tools, when
/// the run interrupts, then the interrupt events, approvals and pendingToolCalls list call 0
/// before call 2 with the first-drawn id on call 0, the state and events are byte-identical
/// across the six orders, and a resume that answers both by id runs to its end
#[test]
fn tool_phase_requests_in_call_order() {
    for names in
        [["approve", "look", "approve"], ["ask", "look", "ask"], ["approve", "look", "ask"]]
    {
        let runs: Vec<_> = permutations(&[0, 1, 2])
            .iter()
            .map(|order| interrupted(&names, order, Vec::new()))
            .collect();
        let (events, state) = &runs[0];
        let state = state.as_ref().expect("the run interrupts");
        // id-1 is the run's, id-2 the model call's: the two requests draw id-3, then id-4.
        assert_eq!(
            asked(events),
            [("c0".to_owned(), "id-3".to_owned()), ("c2".to_owned(), "id-4".to_owned())],
            "{names:?}"
        );
        let approved: Vec<String> = state
            .approvals
            .iter()
            .map(|request| {
                request.call.as_ref().map(|call| call.call_id.clone()).unwrap_or_default()
            })
            .collect();
        assert_eq!(approved, ["c0", "c2"], "{names:?}");
        let pending: Vec<&str> =
            state.pending_tool_calls.iter().map(|call| call.call_id.as_str()).collect();
        assert_eq!(pending, ["c0", "c2"], "{names:?}");
        let text = |(events, state): &(Vec<AgentEvent>, Option<SerializedRunState>)| {
            serde_json::to_string(&json!([events, state])).expect("JSON")
        };
        for run in &runs {
            assert_eq!(text(run), text(&runs[0]), "{names:?}");
        }
        // The event fixtures of two batches, exact under every completion order (FR-FU17,
        // lugos-u48).
        let case = match names {
            ["approve", "look", "approve"] => {
                Some("conformance/fixtures/events/interrupt-order/two-requests-in-one-batch.jsonl")
            }
            ["ask", "look", "ask"] => {
                Some("conformance/fixtures/events/interrupt-order/two-asks-in-one-batch.jsonl")
            }
            _ => None,
        };
        if let Some(path) = case {
            let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
            lines.push(json!({ "result": RunResult::from_events(events) }));
            assert_eq!(lines, fixture_lines(path), "{names:?}");
        }
        let done = resumed(state);
        assert_eq!(
            done.last().map(|event| json!(event)),
            Some(json!({ "type": "run.finished", "stopReason": "end", "output": "Done." })),
            "{names:?}"
        );
    }
}

/// FR-FU3: given the same three batches whose gated tool calls settle together, every gate
/// opened at once in each of the six orders, and one gate then the other two at once, and two at
/// once then the third, when the run interrupts, then call 0 gets the first-drawn id and the state
/// and events are byte-identical to those of the tool calls settling one at a time
#[test]
fn tool_calls_settling_together() {
    let text = |(events, state): &(Vec<AgentEvent>, Option<SerializedRunState>)| {
        serde_json::to_string(&json!([events, state])).expect("JSON")
    };
    for names in
        [["approve", "look", "approve"], ["ask", "look", "ask"], ["approve", "look", "ask"]]
    {
        let apart = interrupted(&names, &[0, 1, 2], Vec::new());
        assert_eq!(
            asked(&apart.0),
            [("c0".to_owned(), "id-3".to_owned()), ("c2".to_owned(), "id-4".to_owned())],
            "{names:?}"
        );
        for order in permutations(&[0, 1, 2]) {
            let (a, b, c) = (order[0], order[1], order[2]);
            for groups in
                [vec![vec![a, b, c]], vec![vec![a], vec![b, c]], vec![vec![a, b], vec![c]]]
            {
                let together = interrupted_in_groups(&names, &groups, Vec::new());
                assert_eq!(text(&together), text(&apart), "{names:?} {groups:?}");
            }
        }
    }
}

/// FR-FU3: given a batch with a beforeTool interrupt on call 2 and a needsApproval on call 0, and
/// a batch with one request, when each interrupts in every completion order, then the beforeTool
/// request comes first with the id drawn at its consult and the single request keeps its id, as
/// before
#[test]
fn before_tool_request_first() {
    for order in permutations(&[0, 1]) {
        let mut hold_last = Middleware::default();
        hold_last.before_tool = Some(Arc::new(|_, call| {
            let decision = if call.call_id == "c2" {
                Decision::Interrupt { reason: "May I?".to_owned() }
            } else {
                Decision::Proceed
            };
            future::ready(Ok(decision)).boxed()
        }));
        let (mixed, _) = interrupted(&["approve", "look", "look"], &order, vec![hold_last]);
        assert_eq!(
            asked(&mixed),
            [("c2".to_owned(), "id-3".to_owned()), ("c0".to_owned(), "id-4".to_owned())],
            "{order:?}"
        );
        let (_, single) = interrupted(&["approve", "look"], &order, Vec::new());
        assert_eq!(
            json!(single.expect("the run interrupts").approvals),
            json!([{
                "requestId": "id-3",
                "reason": "approve needs approval",
                "call": { "callId": "c0", "name": "approve", "input": "{\"at\":0}" },
                "effect": "write",
            }]),
            "{order:?}"
        );
    }
}
