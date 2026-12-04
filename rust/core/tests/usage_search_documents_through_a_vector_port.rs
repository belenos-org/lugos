// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/search-documents-through-a-vector-port.test.ts
//!
//! Task: give an agent a search tool over the application's documents, through the two retrieval
//! ports the core defines: an `EmbeddingPort` turns text into vectors and a `VectorPort` stores and
//! queries them, keeping only hits whose metadata matches a `Filter` (`matches_filter` is the one
//! rule). Both adapters are written here in memory. A Rust map has no inherited keys, so the
//! reference's check that only own keys count has no counterpart.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentOptions, BoxError, Budget, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, Filter,
    FilterClause, RunOptions, ToolContext, ToolOutput, VectorDocument, VectorHit, VectorPort,
    VectorQuery, VectorRecord, define_agent, matches_filter,
};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, object, text, tool, tool_turn};

/// A toy embedder: letter counts, enough to rank documents that share words with a query.
struct Letters;

impl EmbeddingPort for Letters {
    fn id(&self) -> &str {
        "toy:letters"
    }

    fn embed(
        &self,
        request: EmbeddingRequest,
    ) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        let vector = |text: &str| -> Vec<f64> {
            let lower = text.to_lowercase();
            (b'a'..=b'z')
                .map(|letter| lower.bytes().filter(|&c| c == letter).count() as f64)
                .collect()
        };
        let response = EmbeddingResponse {
            embeddings: request.values.iter().map(|value| vector(value)).collect(),
            input_tokens: Some(request.values.concat().chars().count() as u64),
        };
        future::ready(Ok(response)).boxed()
    }
}

fn embed(values: Vec<String>) -> Vec<Vec<f64>> {
    let mut request = EmbeddingRequest::default();
    request.values = values;
    block_on(Letters.embed(request)).expect("embedded").embeddings
}

fn cosine(a: &[f64], b: &[f64]) -> f64 {
    let dot: f64 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let norm = |v: &[f64]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
    let norms = norm(a) * norm(b);
    dot / if norms == 0.0 { 1.0 } else { norms }
}

/// An in-memory vector store; a real adapter would be a database.
#[derive(Default)]
struct MemoryVectors(Mutex<HashMap<String, VectorDocument>>);

impl VectorPort for MemoryVectors {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        self.0.lock().expect("unpoisoned").insert(document.document_id.clone(), document);
        future::ready(Ok(())).boxed()
    }

    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        let found =
            self.0.lock().expect("unpoisoned").get(document_id).map(|d| d.fingerprint.clone());
        future::ready(Ok(found)).boxed()
    }

    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.0.lock().expect("unpoisoned").remove(document_id);
        future::ready(Ok(())).boxed()
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        let documents = self.0.lock().expect("unpoisoned");
        let mut hits: Vec<VectorHit> = documents
            .values()
            .flat_map(|document| document.chunks.iter())
            .filter(|chunk| matches_filter(&chunk.metadata, &query.filter))
            .map(|chunk| VectorHit {
                id: chunk.id.clone(),
                document_id: chunk.document_id.clone(),
                content: chunk.content.clone(),
                metadata: chunk.metadata.clone(),
                similarity: cosine(&query.vector, &chunk.vector),
            })
            .collect();
        hits.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
        hits.truncate(query.top_k);
        future::ready(Ok(hits)).boxed()
    }
}

fn index(vectors: &MemoryVectors, document_id: &str, tenant: &str, texts: &[&str]) {
    let embeddings = embed(texts.iter().map(|text| (*text).to_owned()).collect());
    let chunks = texts
        .iter()
        .zip(embeddings)
        .enumerate()
        .map(|(at, (content, vector))| VectorRecord {
            id: format!("{document_id}#{at}"),
            document_id: document_id.to_owned(),
            content: (*content).to_owned(),
            metadata: object(json!({ "tenant": tenant, "public": tenant == "acme" })),
            vector,
        })
        .collect();
    let document = VectorDocument {
        document_id: document_id.to_owned(),
        fingerprint: format!("v1:{}", texts.len()),
        chunks,
    };
    block_on(vectors.replace_document(document)).expect("stored");
}

/// The caller's own value: the tenant the run serves.
struct Caller {
    tenant: String,
}

/// given documents of two tenants and a search tool filtered by the caller's tenant, when the
/// model searches, then it only sees that tenant's passages
#[test]
fn the_model_only_sees_its_tenants_passages() {
    let vectors = Arc::new(MemoryVectors::default());
    index(
        &vectors,
        "acme-faq",
        "acme",
        &["Refunds take five days.", "Shipping is free above 50 EUR."],
    );
    index(&vectors, "globex-faq", "globex", &["Refunds are not possible."]);
    assert_eq!(block_on(vectors.fingerprint("acme-faq")).expect("read"), Some("v1:2".to_owned()));

    let store = Arc::clone(&vectors);
    let mut search = tool("search", move |input: Value, ctx: ToolContext<Caller>| {
        let store = Arc::clone(&store);
        async move {
            let query = input["query"].as_str().unwrap_or_default().to_owned();
            let mut request = EmbeddingRequest::default();
            request.values = vec![query];
            let vector = Letters.embed(request).await?.embeddings.remove(0);
            // The filter comes from the application's context, never from the model.
            let filter: Filter = vec![object(json!({ "tenant": ctx.context.tenant }))];
            let hits = store.query(VectorQuery { vector, top_k: 2, filter }).await?;
            let found: Vec<Value> = hits
                .into_iter()
                .map(|hit| json!({ "passage": hit.content, "document": hit.document_id }))
                .collect();
            Ok(ToolOutput::Value(Value::Array(found)))
        }
        .boxed()
    });
    search.spec.description = "Search the help center.".to_owned();
    search.spec.input_schema =
        object(json!({ "type": "object", "properties": { "query": { "type": "string" } } }));
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("s1", "search", r#"{"query":"refunds"}"#)]),
        text(&["Refunds take five days."]),
    ]));
    let mut options = AgentOptions::<Caller>::default();
    options.name = "help".to_owned();
    options.tools = vec![search.arc()];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");

    let context = RunOptions::new(Caller { tenant: "acme".to_owned() });
    block_on(agent.run("How long do refunds take?", context).expect("starts").result());

    let sent = serde_json::to_string(&model.sent()[1].messages.last()).expect("JSON");
    assert!(sent.contains("Refunds take five days."));
    assert!(!sent.contains("globex"));

    block_on(vectors.delete_document("acme-faq")).expect("deleted");
    assert_eq!(block_on(vectors.fingerprint("acme-faq")).expect("read"), None);
}

/// given metadata and filters, when matchesFilter checks them, then every clause must hold, each
/// key needs an own, strictly equal value, a missing key never matches, and an empty filter holds
#[test]
fn matches_filter_is_the_one_rule() {
    let clause = |value: Value| -> FilterClause { object(value) };
    let tenant = clause(json!({ "tenant": "acme" }));
    let published = clause(json!({ "public": true }));
    let metadata = object(json!({ "tenant": "acme", "public": true, "year": 2026 }));

    assert!(matches_filter(&metadata, &[tenant.clone(), published]));
    assert!(!matches_filter(&metadata, &[tenant, clause(json!({ "public": false }))]));
    assert!(!matches_filter(&metadata, &[clause(json!({ "year": "2026" }))]));
    // A missing key is not null: failing closed keeps unlabelled documents out.
    let archived = clause(json!({ "archived": null }));
    assert!(!matches_filter(&object(json!({ "tenant": "acme" })), &[archived.clone()]));
    assert!(matches_filter(&object(json!({ "archived": null })), &[archived]));
    // An empty filter or clause holds: refusing it is the caller's check.
    assert!(matches_filter(&metadata, &[]));
    assert!(matches_filter(&metadata, &[Map::new()]));
}
