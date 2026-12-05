// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Shared doubles of lugos-rag's tests.
#![allow(dead_code)]

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, Filter, LugosError, VectorDocument, VectorHit,
    VectorPort, VectorQuery,
};
use serde_json::{Map, Value};
use std::sync::{Arc, Mutex};

/// The embeddings `embedder` gives `values`.
pub fn embed(embedder: &dyn EmbeddingPort, values: &[&str]) -> Vec<Vec<f64>> {
    let mut request = EmbeddingRequest::default();
    request.values = values.iter().map(|value| (*value).to_owned()).collect();
    block_on(embedder.embed(request)).expect("embedded").embeddings
}

/// The ids of the hits of `query` on `port`, unfiltered.
pub fn query(
    port: &dyn VectorPort,
    vector: Vec<f64>,
    top_k: usize,
    filter: Filter,
) -> Vec<VectorHit> {
    block_on(port.query(VectorQuery { vector, top_k, filter })).expect("queried")
}

/// A JSON object.
pub fn object(value: Value) -> Map<String, Value> {
    serde_json::from_value(value).expect("an object")
}

/// A filter written as JSON.
pub fn filter(value: Value) -> Filter {
    serde_json::from_value(value).expect("a filter")
}

/// The lugos error a failure carries.
pub fn error_of(error: &BoxError) -> &LugosError {
    error.downcast_ref::<LugosError>().expect("a LugosError")
}

/// A hit of the published status with a title and an owner.
pub fn hit(id: &str, similarity: f64) -> VectorHit {
    VectorHit {
        id: id.to_owned(),
        document_id: id.split('#').next().unwrap_or(id).to_owned(),
        content: format!("Content of {id}."),
        metadata: object(serde_json::json!({
            "status": "published", "title": format!("Title of {id}"), "owner": "editorial",
        })),
        similarity,
    }
}

/// A vector store adapter whose query returns `hits` whatever it is asked, ignoring the filter
/// and `top_k`, and records each filter.
#[derive(Default)]
pub struct StoreReturning {
    pub hits: Vec<VectorHit>,
    pub filters: Mutex<Vec<Filter>>,
}

pub fn store_returning(hits: Vec<VectorHit>) -> Arc<StoreReturning> {
    Arc::new(StoreReturning { hits, filters: Mutex::default() })
}

impl StoreReturning {
    pub fn filters(&self) -> Vec<Filter> {
        self.filters.lock().expect("unpoisoned").clone()
    }
}

impl VectorPort for StoreReturning {
    fn replace_document(&self, _: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        future::ready(Ok(())).boxed()
    }

    fn fingerprint<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        future::ready(Ok(None)).boxed()
    }

    fn delete_document<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        future::ready(Ok(())).boxed()
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        self.filters.lock().expect("unpoisoned").push(query.filter);
        future::ready(Ok(self.hits.clone())).boxed()
    }
}

/// A model reply that makes one tool call per `(callId, name, input)`.
pub fn calls(calls: &[(&str, &str, Value)]) -> Vec<lugos_core::ModelStreamPart> {
    let mut parts: Vec<Value> = calls
        .iter()
        .map(|(call_id, name, input)| {
            let input = input.as_str().map_or_else(|| input.to_string(), str::to_owned);
            serde_json::json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input })
        })
        .collect();
    parts.push(serde_json::json!({
        "type": "finish", "finishReason": { "unified": "tool-calls" },
        "usage": { "inputTokens": 10, "outputTokens": 5 },
    }));
    serde_json::from_value(Value::Array(parts)).expect("stream parts")
}

/// A final text reply.
pub fn final_text(text: &str) -> Vec<lugos_core::ModelStreamPart> {
    serde_json::from_value(serde_json::json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 2 } },
    ]))
    .expect("stream parts")
}

/// An agent named `reader` with the scripted model, tools and middleware, at most `max_steps`.
pub fn reader<C: Send + Sync + 'static>(
    turns: Vec<Vec<lugos_core::ModelStreamPart>>,
    tools: Vec<Arc<dyn lugos_core::Tool<C>>>,
    middleware: Vec<lugos_core::Middleware<C>>,
    max_steps: u64,
) -> lugos_core::Agent<C> {
    let mut options = lugos_core::AgentOptions::default();
    options.name = "reader".to_owned();
    options.tools = tools;
    options.middleware = middleware;
    options.clock = Some(Arc::new(lugos_testing::fixed_clock(0, 0)));
    options.ids = Some(Arc::new(lugos_testing::sequential_ids("")));
    let model = Arc::new(lugos_testing::fake_model(turns));
    lugos_core::define_agent(model, lugos_core::Budget::new(max_steps), options).expect("an agent")
}

/// Every event of a run.
pub fn events(handle: Result<lugos_core::RunHandle, LugosError>) -> Vec<lugos_core::AgentEvent> {
    use futures::StreamExt;
    block_on(handle.expect("the run starts").collect())
}

/// The tool results a run emitted, in order.
pub fn tool_results(events: &[lugos_core::AgentEvent]) -> Vec<lugos_core::ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            lugos_core::AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

/// The stop reason of `run.finished`, as the reference's string.
pub fn stop_reason(events: &[lugos_core::AgentEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            lugos_core::AgentEvent::RunFinished { stop_reason, .. } => {
                serde_json::to_value(stop_reason).ok()?.as_str().map(str::to_owned)
            }
            _ => None,
        })
        .collect()
}

/// Reads `value` as `T`.
pub fn from_json<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("a well-formed test value")
}
