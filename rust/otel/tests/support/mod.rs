// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the helpers
//! The test oracle (ADR 0010, section 5; ADR 0018, section 13): a hand-written recording tracer and
//! meter, the doubles of the caller's OpenTelemetry objects that `fixtures/otel/` was recorded
//! with, and scripted agents over offline models, fixed clocks and sequential ids.

pub mod conventions;
pub mod stepping;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{Stream, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, BoxError, Budget, ConversationExchange, ConversationStore,
    Effect, ModelStreamPart, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_otel::{
    Attributes, Counter, Histogram, Meter, MetricAttributes, Span, SpanKind, TextMapPropagator,
    Tracer,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One recorded span, in the form of `fixtures/otel/`: `id` (`span-<n>`, by start), `parent`, the
/// name, the kind, the start and end in ms, the attributes it ended with and its status.
#[derive(Debug, Clone, PartialEq)]
pub struct Recorded {
    pub id: String,
    pub parent: Option<String>,
    pub trace: usize,
    pub name: String,
    pub kind: SpanKind,
    pub start: u64,
    pub end: Option<u64>,
    pub ended: usize,
    pub attributes: Attributes,
    pub error: bool,
    /// How many times the span was ended, and whether it was changed after its end.
    pub ends: usize,
    pub late: bool,
}

impl Recorded {
    /// The span as the fixtures write it.
    pub fn json(&self) -> Value {
        json!({
            "id": self.id,
            "parent": self.parent,
            "name": self.name,
            "kind": if self.kind == SpanKind::Client { "client" } else { "internal" },
            "start": self.start,
            "end": self.end,
            "attributes": self.attributes,
            "status": if self.error { "error" } else { "unset" },
        })
    }

    /// The span's duration in seconds.
    pub fn seconds(&self) -> f64 {
        (self.end.unwrap_or(self.start) - self.start) as f64 / 1000.0
    }

    /// The attribute `key`, or `Value::Null` without it.
    pub fn attr(&self, key: &str) -> Value {
        self.attributes.get(key).cloned().unwrap_or(Value::Null)
    }

    /// The 16-hex-digit span id that the W3C propagator writes.
    pub fn span_id(&self) -> String {
        format!("{:016x}", self.id.trim_start_matches("span-").parse::<u64>().unwrap_or(0))
    }

    /// The 32-hex-digit trace id that the W3C propagator writes.
    pub fn trace_id(&self) -> String {
        format!("{:032x}", self.trace)
    }
}

#[derive(Default)]
struct Spans {
    spans: Vec<Recorded>,
    traces: usize,
    ended: usize,
    /// The first span `spans()` lists: those before it were reset.
    from: usize,
}

/// A tracer that keeps every span it starts, its parent read from the context it is given. Its
/// clones share the record.
#[derive(Clone, Default)]
pub struct RecordingTracer(Arc<Mutex<Spans>>);

/// The recording tracer's context: the index of its span, or none for a root context.
#[derive(Debug, Clone, PartialEq)]
pub struct Ctx(pub Option<usize>);

/// A span of the recording tracer.
pub struct RecordingSpan {
    record: Arc<Mutex<Spans>>,
    index: usize,
}

impl RecordingTracer {
    /// Every span started so far, in start order.
    pub fn spans(&self) -> Vec<Recorded> {
        let record = lock(&self.0);
        record.spans[record.from..].to_vec()
    }

    /// The ended spans, in the order they ended.
    pub fn finished(&self) -> Vec<Recorded> {
        let mut ended: Vec<Recorded> =
            self.spans().into_iter().filter(|span| span.end.is_some()).collect();
        ended.sort_by_key(|span| span.ended);
        ended
    }

    /// Forgets the spans recorded so far; the counts go on.
    pub fn reset(&self) {
        let mut record = lock(&self.0);
        record.from = record.spans.len();
    }

    /// The spans started and ended since the tracer was made.
    pub fn counts(&self) -> (usize, usize) {
        let record = lock(&self.0);
        (record.spans.len(), record.ended)
    }

    /// The one span named `name`.
    pub fn only(&self, name: &str) -> Recorded {
        let found: Vec<Recorded> =
            self.spans().into_iter().filter(|span| span.name == name).collect();
        assert_eq!(found.len(), 1, "{} spans are named {name}", found.len());
        found[0].clone()
    }

    /// The spans whose name starts with `prefix`, sorted by `lugos.step` for chat spans.
    pub fn named(&self, prefix: &str) -> Vec<Recorded> {
        let mut found: Vec<Recorded> =
            self.spans().into_iter().filter(|span| span.name.starts_with(prefix)).collect();
        found.sort_by_key(|span| span.attr("lugos.step").as_u64().unwrap_or(0));
        found
    }

    /// Starts a span of the caller's own, such as a request span.
    pub fn start_own(&self, name: &str) -> (RecordingSpan, Ctx) {
        let span = self.start_span(name, SpanKind::Internal, 0, &Attributes::new(), None);
        let context = Ctx(Some(span.index));
        (span, context)
    }
}

impl Tracer for RecordingTracer {
    type Context = Ctx;
    type Span = RecordingSpan;

    fn start_span(
        &self,
        name: &str,
        kind: SpanKind,
        start: u64,
        attributes: &Attributes,
        parent: Option<&Ctx>,
    ) -> RecordingSpan {
        let mut record = lock(&self.0);
        let parent = parent.and_then(|context| context.0).map(|index| record.spans[index].clone());
        let trace = match &parent {
            Some(parent) => parent.trace,
            None => {
                record.traces += 1;
                record.traces
            }
        };
        let index = record.spans.len();
        record.spans.push(Recorded {
            id: format!("span-{}", index + 1),
            parent: parent.map(|parent| parent.id),
            trace,
            name: name.to_owned(),
            kind,
            start,
            end: None,
            ended: 0,
            attributes: attributes.clone(),
            error: false,
            ends: 0,
            late: false,
        });
        RecordingSpan { record: Arc::clone(&self.0), index }
    }

    fn with_span(&self, _parent: Option<&Ctx>, span: &RecordingSpan) -> Ctx {
        Ctx(Some(span.index))
    }
}

impl Span for RecordingSpan {
    fn set_attributes(&mut self, attributes: &Attributes) {
        let mut record = lock(&self.record);
        if let Some(span) = record.spans.get_mut(self.index) {
            span.late |= span.ends > 0;
            span.attributes.extend(attributes.clone());
        }
    }

    fn set_error(&mut self) {
        if let Some(span) = lock(&self.record).spans.get_mut(self.index) {
            span.late |= span.ends > 0;
            span.error = true;
        }
    }

    fn end(&mut self, at: u64) {
        let mut record = lock(&self.record);
        record.ended += 1;
        let ended = record.ended;
        if let Some(span) = record.spans.get_mut(self.index) {
            span.end = Some(at);
            span.ended = ended;
            span.ends += 1;
        }
    }
}

/// A hand-written W3C Trace Context propagator over the recording tracer: it writes
/// `traceparent` (version `00`, sampled) for the context's span.
pub struct W3c(pub RecordingTracer);

impl TextMapPropagator<Ctx> for W3c {
    fn inject(&self, context: &Ctx, carrier: &mut BTreeMap<String, String>) {
        let Some(index) = context.0 else { return };
        let Some(span) = lock(&self.0.0).spans.get(index).cloned() else { return };
        carrier.insert(
            "traceparent".to_owned(),
            format!("00-{}-{}-01", span.trace_id(), span.span_id()),
        );
    }
}

/// The fields of a `traceparent` value: version, trace id, parent id and flags.
pub fn traceparent(headers: &BTreeMap<String, String>) -> Option<[String; 4]> {
    let parts: Vec<String> = headers.get("traceparent")?.split('-').map(str::to_owned).collect();
    parts.try_into().ok()
}

/// One instrument the recording meter created.
#[derive(Debug, Clone, PartialEq)]
pub struct Created {
    pub name: String,
    pub kind: &'static str,
    pub unit: String,
    pub buckets: Option<Vec<f64>>,
}

/// One value recorded on an instrument.
#[derive(Debug, Clone, PartialEq)]
pub struct Measured {
    pub name: String,
    pub value: f64,
    pub attributes: MetricAttributes,
}

impl Measured {
    /// The measurement as the fixtures write it.
    pub fn json(&self) -> Value {
        json!({ "name": self.name, "value": self.value, "attributes": self.attributes })
    }
}

#[derive(Default)]
struct Metrics {
    created: Vec<Created>,
    measured: Vec<Measured>,
}

/// A meter that keeps each histogram and counter created and each value recorded.
#[derive(Clone, Default)]
pub struct RecordingMeter(Arc<Mutex<Metrics>>);

struct Instrument(Arc<Mutex<Metrics>>, String);

impl RecordingMeter {
    /// The instruments created, in order.
    pub fn created(&self) -> Vec<Created> {
        lock(&self.0).created.clone()
    }

    /// Every measurement, in order.
    pub fn measured(&self) -> Vec<Measured> {
        lock(&self.0).measured.clone()
    }

    /// The measurements of the instrument `name`, in order.
    pub fn of(&self, name: &str) -> Vec<Measured> {
        self.measured().into_iter().filter(|each| each.name == name).collect()
    }

    /// The values of the instrument `name`, in order.
    pub fn values(&self, name: &str) -> Vec<f64> {
        self.of(name).iter().map(|each| each.value).collect()
    }
}

impl Instrument {
    fn push(&self, value: f64, attributes: &MetricAttributes) {
        let name = self.1.clone();
        lock(&self.0).measured.push(Measured { name, value, attributes: attributes.clone() });
    }
}

impl Histogram for Instrument {
    fn record(&self, value: f64, attributes: &MetricAttributes) {
        self.push(value, attributes);
    }
}

impl Counter for Instrument {
    fn add(&self, value: f64, attributes: &MetricAttributes) {
        self.push(value, attributes);
    }
}

impl Meter for RecordingMeter {
    fn create_histogram(&self, name: &str, unit: &str, buckets: &[f64]) -> Box<dyn Histogram> {
        let created = Created {
            name: name.to_owned(),
            kind: "histogram",
            unit: unit.to_owned(),
            buckets: Some(buckets.to_vec()),
        };
        lock(&self.0).created.push(created);
        Box::new(Instrument(Arc::clone(&self.0), name.to_owned()))
    }

    fn create_counter(&self, name: &str, unit: &str) -> Box<dyn Counter> {
        let created = Created {
            name: name.to_owned(),
            kind: "counter",
            unit: unit.to_owned(),
            buckets: None,
        };
        lock(&self.0).created.push(created);
        Box::new(Instrument(Arc::clone(&self.0), name.to_owned()))
    }
}

/// A stream part from its JSON form.
pub fn part(value: Value) -> ModelStreamPart {
    serde_json::from_value(value).expect("a stream part")
}

/// A model turn from its JSON parts.
pub fn turn(parts: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(parts).expect("stream parts")
}

/// A reply that streams `deltas`, calls `calls` (`[callId, name, input]`), then finishes with
/// `usage` when it is given (no `finish` at all with `Value::Null`).
pub fn reply(deltas: &[&str], calls: &[(&str, &str, &str)], usage: Value) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> =
        deltas.iter().map(|delta| json!({ "type": "text-delta", "delta": delta })).collect();
    for (call_id, name, input) in calls {
        parts.push(json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input }));
    }
    if !usage.is_null() {
        let unified = if calls.is_empty() { "stop" } else { "tool-calls" };
        let mut finish = json!({ "type": "finish", "finishReason": { "unified": unified } });
        if usage != json!("none") {
            finish["usage"] = usage;
        }
        parts.push(finish);
    }
    turn(Value::Array(parts))
}

/// The default usage of a reply: 10 input and 5 output tokens.
pub fn tokens() -> Value {
    json!({ "inputTokens": 10, "outputTokens": 5 })
}

/// What a test tool does with its call.
pub type Execute<C> = Arc<dyn Fn(&ToolContext<C>) -> ToolOutput + Send + Sync>;

/// A tool written in the test: its name, effect, approval and `execute`.
pub struct FnTool<C = ()> {
    pub name: String,
    pub effect: Effect,
    pub approval: bool,
    pub execute: Execute<C>,
}

/// A read tool `name` returning `{ "ok": true }`.
pub fn tool<C: Send + Sync + 'static>(name: &str) -> Arc<dyn Tool<C>> {
    returning(name, json!({ "ok": true }))
}

/// A read tool `name` returning `output`.
pub fn returning<C: Send + Sync + 'static>(name: &str, output: Value) -> Arc<dyn Tool<C>> {
    with(name, move |_| ToolOutput::Value(output.clone()))
}

/// A read tool `name` whose `execute` is given.
pub fn with<C: Send + Sync + 'static>(
    name: &str,
    execute: impl Fn(&ToolContext<C>) -> ToolOutput + Send + Sync + 'static,
) -> Arc<dyn Tool<C>> {
    Arc::new(FnTool {
        name: name.to_owned(),
        effect: Effect::Read,
        approval: false,
        execute: Arc::new(execute),
    })
}

/// A write tool `name` that needs approval and returns `{ "ok": true }`.
pub fn approved<C: Send + Sync + 'static>(name: &str) -> Arc<dyn Tool<C>> {
    Arc::new(FnTool {
        name: name.to_owned(),
        effect: Effect::Write,
        approval: true,
        execute: Arc::new(|_| ToolOutput::Value(json!({ "ok": true }))),
    })
}

impl<C: Send + Sync + 'static> Tool<C> for FnTool<C> {
    fn spec(&self) -> ToolSpec {
        let schema = json!({ "type": "object" });
        ToolSpec {
            name: self.name.clone(),
            description: format!("The {} tool.", self.name),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _input: &'a Value,
        _ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        _input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok((self.execute)(&ctx))).boxed()
    }
}

/// An agent named `name` over the turns of a model `id`, with `tools`, a budget of `steps` steps,
/// the clock fixed at 0 and ids `lugos-<n>`.
pub fn agent_over<C: Send + Sync + 'static>(
    name: &str,
    id: &str,
    turns: Vec<Vec<ModelStreamPart>>,
    tools: Vec<Arc<dyn Tool<C>>>,
    steps: u64,
) -> Agent<C> {
    agent_with(name, id, turns, steps, |options| options.tools = tools)
}

/// As [`agent_over`], with the options changed by `change`.
pub fn agent_with<C: Send + Sync + 'static>(
    name: &str,
    id: &str,
    turns: Vec<Vec<ModelStreamPart>>,
    steps: u64,
    change: impl FnOnce(&mut AgentOptions<C>),
) -> Agent<C> {
    let mut options = AgentOptions::<C>::default();
    name.clone_into(&mut options.name);
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("lugos-")));
    change(&mut options);
    let model = Arc::new(fake_model(turns).with_id(id));
    define_agent(model, Budget::new(steps), options).expect("a valid agent")
}

/// A hand-written agent whose every run yields `events`, as any source of a run's events can.
pub struct Replayed {
    pub name: String,
    pub events: Vec<AgentEvent>,
}

impl<C> lugos_otel::Traceable<C> for Replayed {
    type Run = futures::stream::Iter<std::vec::IntoIter<AgentEvent>>;

    fn name(&self) -> &str {
        &self.name
    }

    fn run(
        &self,
        _input: lugos_core::RunInput,
        _options: lugos_core::RunOptions<C>,
    ) -> Result<Self::Run, lugos_core::LugosError> {
        Ok(futures::stream::iter(self.events.clone()))
    }
}

/// An event from its JSON form.
pub fn event(value: Value) -> AgentEvent {
    serde_json::from_value(value).expect("an event")
}

/// Every event of a run, in order.
pub fn collect(run: impl Stream<Item = AgentEvent> + Unpin) -> Vec<AgentEvent> {
    block_on(run.collect())
}

/// A conversation store in memory.
#[derive(Default)]
pub struct MemoryConversations(Mutex<BTreeMap<String, Vec<ConversationExchange>>>);

impl ConversationStore for MemoryConversations {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        let all = lock(&self.0).get(id).cloned().unwrap_or_default();
        let skip = all.len().saturating_sub(last);
        future::ready(Ok(all.into_iter().skip(skip).collect())).boxed()
    }

    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        lock(&self.0).entry(id.to_owned()).or_default().push(exchange);
        future::ready(Ok(())).boxed()
    }
}
