// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/answer-with-a-tool.test.ts
//!
//! Task: answer a customer's question with an agent that calls one of the application's tools.
//!
//! The model is a `ModelPort` written here: model call n streams turn n of a script, so the run is
//! the same on every machine. A real application passes a provider adapter instead.

use futures::executor::block_on;
use futures::future::{BoxFuture, poll_fn};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Clock, Effect, IdGen, Message, ModelPort,
    ModelRequest, ModelStreamPart, ResponseFormat, RunOptions, StopReason, Tool, ToolChoice,
    ToolContext, ToolError, ToolErrorCode, ToolOutput, ToolSpec, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;

/// A scripted model: model call n streams turn n and keeps the request it received.
struct ScriptedModel {
    id: String,
    turns: Vec<Value>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ScriptedModel {
    fn new(id: &str, turns: Vec<Value>) -> Arc<Self> {
        Arc::new(Self { id: id.to_owned(), turns, requests: Mutex::new(Vec::new()) })
    }

    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().expect("unpoisoned").clone()
    }
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        requests.push(request);
        let turn = self.turns.get(requests.len() - 1).cloned().expect("a scripted turn");
        let parts: Vec<ModelStreamPart> = serde_json::from_value(turn).expect("stream parts");
        stream::iter(parts).boxed()
    }
}

/// Deterministic time and ids, so that events compare equal from one run to the next.
struct FixedClock;

impl Clock for FixedClock {
    fn now(&self) -> u64 {
        1_767_225_600_000
    }
}

struct SequentialIds(&'static str, AtomicU64);

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!("{}{}", self.0, self.1.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

/// What the application knows about the caller: it comes from authentication, never from the
/// model.
struct Shop {
    customer_id: String,
}

/// What the order-status tool saw of each call: step, call id and idempotency key.
type Seen = Arc<Mutex<Vec<(u64, String, String, bool)>>>;

struct OrderStatus {
    seen: Seen,
}

const INSTRUCTIONS: &str = "Answer questions about orders. Use order_status; never guess a status.";

impl Tool<Shop> for OrderStatus {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": "order_status",
            "description": "Look up the delivery status of one of the customer’s orders by its id.",
            "inputSchema": {
                "type": "object",
                "properties": { "orderId": { "type": "string" } },
                "required": ["orderId"],
                "additionalProperties": false,
            },
        }))
        .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<Shop>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let entry = (ctx.step, ctx.call_id.clone(), ctx.idempotency_key.clone());
        self.seen.lock().expect("unpoisoned").push((
            entry.0,
            entry.1,
            entry.2,
            ctx.signal.is_aborted(),
        ));
        let order_id = input["orderId"].as_str().unwrap_or_default().to_owned();
        let order = match order_id.as_str() {
            "A-1001" => Some(("c-42", "shipped, arriving Thursday")),
            "A-1002" => Some(("c-7", "preparing")),
            _ => None,
        };
        let output = match order {
            // Another customer's order is reported exactly like a missing one.
            Some((customer, status)) if customer == ctx.context.customer_id => {
                ToolOutput::Value(json!({ "orderId": order_id, "status": status }))
            }
            _ => ToolOutput::Error(ToolError::new(
                ToolErrorCode::ToolFailed,
                format!("no order {order_id} for this customer"),
            )),
        };
        futures::future::ready(Ok(output)).boxed()
    }
}

fn assistant(turns: Vec<Value>) -> (lugos_core::Agent<Shop>, Arc<ScriptedModel>, Seen) {
    let model = ScriptedModel::new("fake:support", turns);
    let seen = Seen::default();
    let mut options = AgentOptions::<Shop>::default();
    options.name = "order-assistant".to_owned();
    options.instructions = Some(INSTRUCTIONS.to_owned());
    options.tools = vec![Arc::new(OrderStatus { seen: Arc::clone(&seen) })];
    options.clock = Some(Arc::new(FixedClock));
    options.ids = Some(Arc::new(SequentialIds("order-", AtomicU64::new(0))));
    let mut budget = Budget::new(4);
    budget.max_input_tokens = Some(20_000);
    budget.max_output_tokens = Some(1_000);
    let agent = define_agent(model.clone(), budget, options).expect("a valid agent");
    (agent, model, seen)
}

fn ask_for_order(order_id: &str) -> Value {
    let input = format!(r#"{{"orderId":"{order_id}"}}"#);
    json!([
        { "type": "tool-call", "callId": "call-1", "name": "order_status", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 120, "outputTokens": 18 } },
    ])
}

fn answer(deltas: &[&str]) -> Value {
    let mut parts: Vec<Value> =
        deltas.iter().map(|delta| json!({ "type": "text-delta", "delta": delta })).collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 190, "outputTokens": 11 } }));
    Value::Array(parts)
}

fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("a JSON form")
}

fn tool_results(events: &[AgentEvent]) -> Vec<Value> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(to_json(result)),
            _ => None,
        })
        .collect()
}

/// given an order-status tool and a model that calls it, when the customer asks about an order,
/// then the run streams the tool call, its result and the answer, and the result sums the usage
#[test]
fn the_run_streams_the_tool_call_its_result_and_the_answer() {
    let (agent, model, seen) = assistant(vec![
        ask_for_order("A-1001"),
        answer(&["Your order A-1001 has shipped ", "and arrives Thursday."]),
    ]);
    let options = RunOptions::new(Shop { customer_id: "c-42".to_owned() });

    let mut run = agent.run("Where is my order A-1001?", options).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());

    let call =
        json!({ "callId": "call-1", "name": "order_status", "input": r#"{"orderId":"A-1001"}"# });
    let tool_result = json!({
        "callId": "call-1",
        "name": "order_status",
        "kind": "value",
        "output": { "orderId": "A-1001", "status": "shipped, arriving Thursday" },
    });
    assert_eq!(
        to_json(&events),
        json!([
            { "type": "run.started", "runId": "order-1", "agent": "order-assistant", "model": "fake:support" },
            { "type": "step.started", "step": 1 },
            { "type": "usage", "usage": { "inputTokens": 120, "outputTokens": 18 } },
            { "type": "tool.call", "call": call },
            { "type": "tool.result", "result": tool_result },
            { "type": "step.started", "step": 2 },
            { "type": "text.delta", "messageId": "order-3", "delta": "Your order A-1001 has shipped " },
            { "type": "text.delta", "messageId": "order-3", "delta": "and arrives Thursday." },
            { "type": "usage", "usage": { "inputTokens": 190, "outputTokens": 11 } },
            {
                "type": "run.finished",
                "stopReason": "end",
                "output": "Your order A-1001 has shipped and arrives Thursday.",
            },
        ])
    );
    let usage = Usage { input_tokens: 310, output_tokens: 29, ..Usage::default() };
    assert_eq!(result.output, Some(json!("Your order A-1001 has shipped and arrives Thursday.")));
    assert_eq!(result.usage, usage);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.error, None);

    // The tool received the caller's context, never something the model chose, and the run's
    // signal, not fired.
    assert_eq!(
        *seen.lock().expect("unpoisoned"),
        vec![(1, "call-1".to_owned(), "order-1:1:0".to_owned(), false)]
    );

    // The model sees the tool as a ToolSpec, and the conversation as messages: the instructions
    // are the only system message; the question and the tool result travel as user and tool data.
    let requests = model.requests();
    let spec = OrderStatus { seen: Seen::default() }.spec();
    assert_eq!(requests[0].tools, vec![spec]);
    assert_eq!(requests[0].tool_choice, ToolChoice::Auto);
    assert_eq!(requests[0].response_format, ResponseFormat::Text);
    let system = json!({ "role": "system", "content": INSTRUCTIONS });
    let user = json!({ "role": "user", "content": [{ "type": "text", "text": "Where is my order A-1001?" }] });
    let mut asked = call.clone();
    asked["type"] = json!("tool-call");
    let reply = json!({ "role": "assistant", "content": [asked] });
    let mut answered = tool_result.clone();
    answered["type"] = json!("tool-result");
    let results = json!({ "role": "tool", "content": [answered] });
    assert_eq!(to_json(&requests[0].messages), json!([system, user]));
    assert_eq!(to_json(&requests[1].messages), json!([system, user, reply, results]));

    // What the model received for the tool call is the tool-result part of the next model call's
    // last message, and it equals the output of the tool.result event. Matching a message on its
    // variant gives its content type.
    let received = match requests[1].messages.last() {
        Some(Message::Tool { content }) => {
            content.first().map(to_json).map(|part| part["output"].clone())
        }
        _ => None,
    };
    assert_eq!(
        received,
        Some(json!({ "orderId": "A-1001", "status": "shipped, arriving Thursday" }))
    );
    assert_eq!(received, Some(tool_results(&events)[0]["output"].clone()));
}

/// given another customer’s order id, when the tool answers with toolError, then the model
/// receives an error result with its code and message and the run goes on
#[test]
fn a_tool_error_reaches_the_model_and_the_run_goes_on() {
    let (agent, model, _) =
        assistant(vec![ask_for_order("A-1002"), answer(&["I cannot find it."])]);

    let options = RunOptions::new(Shop { customer_id: "c-42".to_owned() });
    let mut run = agent.run("Where is my order A-1002?", options).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());

    let output = json!({ "code": "tool_failed", "message": "no order A-1002 for this customer" });
    assert_eq!(
        tool_results(&events),
        vec![
            json!({ "callId": "call-1", "name": "order_status", "kind": "error", "output": output })
        ]
    );
    assert_eq!(
        to_json(&model.requests()[1].messages.last()),
        json!({
            "role": "tool",
            "content": [
                { "type": "tool-result", "callId": "call-1", "name": "order_status", "kind": "error", "output": output },
            ],
        })
    );
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
}

/// A tool written as a closure over its outcome.
struct Simple<F> {
    name: &'static str,
    execute: F,
}

impl<F> Tool for Simple<F>
where
    F: Fn() -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync,
{
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": self.name,
            "description": format!("The {} lookup.", self.name),
            "inputSchema": { "type": "object" },
        }))
        .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        (self.execute)()
    }
}

fn simple<F>(name: &'static str, execute: F) -> Arc<dyn Tool>
where
    F: Fn() -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync + 'static,
{
    Arc::new(Simple { name, execute })
}

/// given a tool that returns a plain object shaped like an error, when it runs, then the object
/// is an ordinary value: only toolError makes an error result
#[test]
fn only_a_tool_error_makes_an_error_result() {
    // In Rust the outcome's type says it: `ToolOutput::Error` is an error result, and a value is
    // a value, whatever its shape.
    let made = ToolError::new(ToolErrorCode::ToolTimeout, "the carrier did not answer");
    assert_eq!(made.code, ToolErrorCode::ToolTimeout);
    assert_eq!(to_json(&made.code), json!("tool_timeout"));
    let lookalike = json!({ "code": "tool_timeout", "message": "a field of the order record" });

    let returned = lookalike.clone();
    let record = simple("record", move || {
        futures::future::ready(Ok(ToolOutput::Value(returned.clone()))).boxed()
    });
    let model = ScriptedModel::new(
        "fake:support",
        vec![
            json!([
                { "type": "tool-call", "callId": "r", "name": "record", "input": "{}" },
                { "type": "finish", "finishReason": { "unified": "tool-calls" } },
            ]),
            answer(&["Done."]),
        ],
    );
    let mut options = AgentOptions::<()>::default();
    options.name = "records".to_owned();
    options.tools = vec![record];
    let agent = define_agent(model, Budget::new(2), options).expect("a valid agent");
    let run = agent.run("Show the record.", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.collect());
    assert_eq!(
        tool_results(&events),
        vec![json!({ "callId": "r", "name": "record", "kind": "value", "output": lookalike })]
    );
}

/// Completes after letting the other futures of the same task run once.
async fn yield_now() {
    let mut yielded = false;
    poll_fn(|context| {
        if yielded {
            return Poll::Ready(());
        }
        yielded = true;
        context.waker().wake_by_ref();
        Poll::Pending
    })
    .await;
}

/// given a reply with three tool calls and maxParallelTools: 2, when the tools run, then at most
/// two run at once and the results follow call order, whatever order they finish in
#[test]
fn at_most_two_tools_run_at_once_and_results_follow_call_order() {
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let started = Arc::new(Mutex::new(Vec::<&'static str>::new()));
    let finish = Arc::new(Mutex::new(std::collections::HashMap::new()));
    let slow = |name: &'static str| {
        let (running, most, started, finish) =
            (Arc::clone(&running), Arc::clone(&most), Arc::clone(&started), Arc::clone(&finish));
        simple(name, move || {
            let now = running.fetch_add(1, Ordering::SeqCst) + 1;
            most.fetch_max(now, Ordering::SeqCst);
            started.lock().expect("unpoisoned").push(name);
            let (done, finished) = futures::channel::oneshot::channel::<()>();
            finish.lock().expect("unpoisoned").insert(name, done);
            let running = Arc::clone(&running);
            async move {
                finished.await.ok();
                running.fetch_sub(1, Ordering::SeqCst);
                Ok(ToolOutput::Value(json!(name)))
            }
            .boxed()
        })
    };
    let model = ScriptedModel::new(
        "fake:support",
        vec![
            json!([
                { "type": "tool-call", "callId": "a", "name": "stock", "input": "{}" },
                { "type": "tool-call", "callId": "b", "name": "price", "input": "{}" },
                { "type": "tool-call", "callId": "c", "name": "delivery", "input": "{}" },
                { "type": "finish", "finishReason": { "unified": "tool-calls" } },
            ]),
            answer(&["In stock, 12 EUR, tomorrow."]),
        ],
    );
    let mut options = AgentOptions::<()>::default();
    options.name = "catalogue".to_owned();
    options.tools = vec![slow("stock"), slow("price"), slow("delivery")];
    options.max_parallel_tools = 2;
    let agent = define_agent(model, Budget::new(2), options).expect("a valid agent");

    let mut run = agent
        .run("Tell me everything about item 7.", RunOptions::default())
        .expect("the run starts");
    let release = |name: &str| {
        if let Some(done) = finish.lock().expect("unpoisoned").remove(name) {
            done.send(()).ok();
        }
    };
    let count = || started.lock().expect("unpoisoned").len();
    let consumed = run.by_ref().collect::<Vec<AgentEvent>>();
    // Yielding lets the run start its tools; finish the second tool first.
    let steer = async {
        while count() < 2 {
            yield_now().await;
        }
        yield_now().await;
        assert_eq!(*started.lock().expect("unpoisoned"), vec!["stock", "price"]);
        release("price");
        while count() < 3 {
            yield_now().await;
        }
        release("stock");
        release("delivery");
    };
    let (events, ()) = block_on(futures::future::join(consumed, steer));

    assert_eq!(most.load(Ordering::SeqCst), 2);
    let ids: Vec<Value> =
        tool_results(&events).iter().map(|result| result["callId"].clone()).collect();
    assert_eq!(ids, vec![json!("a"), json!("b"), json!("c")]);
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
}

/// given a reply with five tool calls and no maxParallelTools, when the tools run, then at most
/// four run at once, and a tool that returns undefined sends null back
#[test]
fn at_most_four_tools_run_at_once_by_default() {
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (release, four_running) = futures::channel::oneshot::channel::<()>();
    let release = Arc::new(Mutex::new(Some(release)));
    let four_running = four_running.shared();
    let notify = {
        let (running, most) = (Arc::clone(&running), Arc::clone(&most));
        simple("notify", move || {
            let now = running.fetch_add(1, Ordering::SeqCst) + 1;
            most.fetch_max(now, Ordering::SeqCst);
            let (running, four_running) = (Arc::clone(&running), four_running.clone());
            let release = Arc::clone(&release);
            async move {
                if now == 4 {
                    // Pending once first, so that a fifth tool call would start now if the
                    // default allowed it.
                    let mut yielded = false;
                    futures::future::poll_fn(|cx| {
                        if yielded {
                            return std::task::Poll::Ready(());
                        }
                        yielded = true;
                        cx.waker().wake_by_ref();
                        std::task::Poll::Pending
                    })
                    .await;
                    if let Some(release) = release.lock().expect("unpoisoned").take() {
                        release.send(()).ok();
                    }
                }
                four_running.await.ok();
                running.fetch_sub(1, Ordering::SeqCst);
                // A tool with nothing to return sends JSON null back.
                Ok(ToolOutput::Value(Value::Null))
            }
            .boxed()
        })
    };
    let mut five: Vec<Value> = (1..=5)
        .map(|n| json!({ "type": "tool-call", "callId": n.to_string(), "name": "notify", "input": "{}" }))
        .collect();
    five.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    let model = ScriptedModel::new(
        "fake:support",
        vec![Value::Array(five), answer(&["All five warehouses know."])],
    );
    let mut options = AgentOptions::<()>::default();
    options.name = "dispatch".to_owned();
    options.tools = vec![notify];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");

    let run = agent.run("Tell every warehouse.", RunOptions::default()).expect("the run starts");
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
    assert_eq!(most.load(Ordering::SeqCst), 4);
    let content: Vec<Value> = (1..=5)
        .map(|n| {
            json!({ "type": "tool-result", "callId": n.to_string(), "name": "notify", "kind": "value", "output": null })
        })
        .collect();
    assert_eq!(
        to_json(&model.requests()[1].messages.last()),
        json!({ "role": "tool", "content": content })
    );
}
