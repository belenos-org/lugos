// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Tool calls of one batch that settle together (M16 J-1 correction, ADR 0020 §2): the
//! reference's new FR-FU3 case of `core/test/unit/interrupt-order.test.ts`, written during the
//! pin window; the pin move gives it its place in `unit_interrupt_order.rs`.

mod support;

use futures::FutureExt;
use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::StreamExt;
use lugos_core::{
    AgentEvent, BoxError, Budget, Effect, Elicitation, Middleware, RunOptions, SerializedRunState,
    Tool, ToolContext, ToolElicitation, ToolOutput, ToolSpec, define_agent,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::task::{Poll, Waker};
use support::{ScriptedModel, object, settings, tool_turn};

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
        let apart = interrupted_in_groups(&names, &[vec![0], vec![1], vec![2]], Vec::new());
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
