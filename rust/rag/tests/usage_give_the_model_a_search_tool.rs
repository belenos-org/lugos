// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/give-the-model-a-search-tool.test.ts
//!
//! Task: let the model search your documents itself, through a retrieval tool. These tests show
//! what the model may send, what it gets back, and how a failing retrieval reaches it as a tool
//! error instead of ending the run. A Rust run always has a context: an application whose callers
//! may lack one gives its context type an absent value (here `Option<Tenant>`), which its
//! mandatory filter turns into no clause, so the tool fails closed. An embedding request carries no
//! signal: an aborted run drops the tool call's future (divergence D-3), so the reference's abort
//! test has no counterpart.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, Effect, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, RunOptions, Tool,
    ToolResultKind, VectorHit, VectorPort,
};
use lugos_rag::{
    ChunkOptions, IndexOptions, MandatoryFilter, RetrievalInput, RetrievalToolOptions,
    RetrieverOptions, SourceDocument, index_documents, retrieval_tool, retriever,
};
use lugos_testing::{hash_embedder, memory_vector_port};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    calls, events, filter, final_text, object, reader, stop_reason, store_returning, tool_results,
};

fn embedder() -> Arc<dyn EmbeddingPort> {
    Arc::new(hash_embedder(64).expect("valid"))
}

fn two_tenants() -> Vec<VectorHit> {
    let hit = |id: &str, similarity: f64| VectorHit {
        id: format!("{id}#0"),
        document_id: id.to_owned(),
        content: format!("{}.", id.to_uppercase()),
        metadata: object(json!({ "tenant": id, "lang": "fr" })),
        similarity,
    };
    vec![hit("a", 0.9), hit("b", 0.8)]
}

/// FR-R2: given a mandatory { status: published } and a model filter { status: draft }, when the
/// retrieval tool runs, then no passage is returned and the result abstains
#[test]
fn a_model_filter_never_replaces_the_mandatory_one() {
    let vectors: Arc<dyn VectorPort> = Arc::new(memory_vector_port());
    let mut indexing =
        IndexOptions::new(embedder(), vectors.clone(), ChunkOptions { size: 200, overlap: 20 });
    for (id, text, status) in [
        ("tides", "# Tides\n\nTides follow the Moon and the Sun.", "published"),
        (
            "tides-draft",
            "# Tides, revised\n\nTides follow the Moon, the Sun and the wind.",
            "draft",
        ),
    ] {
        let mut document = SourceDocument::new(id, text);
        document.metadata = object(json!({ "status": status }));
        indexing.documents.push(document);
    }
    futures::executor::block_on(index_documents(indexing)).expect("indexed");
    let mut options = RetrieverOptions::<()>::new(
        embedder(),
        vectors,
        MandatoryFilter::Fixed(filter(json!([{ "status": "published" }]))),
        5,
    );
    options.source_keys = vec!["status".to_owned()];
    let search =
        retrieval_tool(retriever(options).expect("valid"), RetrievalToolOptions::default());
    assert_eq!(search.spec().name, "search");
    assert_eq!(search.effect(), Effect::Read); // a read tool: approval policies may let it run freely

    // The model asks for drafts in its first tool call, and for anything in its second.
    let ask_for_drafts = RetrievalInput {
        query: "tides moon".to_owned(),
        filter: Some(object(json!({ "status": "draft" }))),
    };
    let ask = serde_json::to_value(&ask_for_drafts).expect("JSON");
    let agent = reader(
        vec![
            calls(&[
                ("call-1", "search", ask),
                ("call-2", "search", json!({ "query": "tides moon" })),
            ]),
            final_text("Done."),
        ],
        vec![Arc::new(search)],
        Vec::new(),
        4,
    );
    let results = tool_results(&events(agent.run("What drives the tides?", RunOptions::default())));

    assert_eq!(results[0].kind, ToolResultKind::Value);
    assert_eq!(results[0].output, json!({ "abstain": true, "passages": [] }));
    let unfiltered = &results[1].output;
    assert_eq!(unfiltered["abstain"], json!(false));
    assert_eq!(unfiltered["passages"].as_array().map(Vec::len), Some(1));
    let passage = &unfiltered["passages"][0];
    assert_eq!(
        (&passage["id"], &passage["documentId"], &passage["source"]),
        (&json!("tides#0"), &json!("tides"), &json!({ "status": "published" }))
    );
}

#[derive(Debug)]
struct Tenant {
    tenant: String,
}

fn tenant(name: &str) -> RunOptions<Tenant> {
    RunOptions::new(Tenant { tenant: name.to_owned() })
}

/// given one agent whose tool, renamed lookup, computes its mandatory filter from the run's
/// context, when tenant a looks up French passages and then tenant b sends a filter of null,
/// number and boolean values, then the store receives each run's tenant clause then the model's
/// clause, and only the tenant's passages come back
#[test]
fn the_tenant_clause_comes_first_in_every_run() {
    let vectors = store_returning(two_tenants());
    let by_tenant = MandatoryFilter::computed(|context: &Tenant| {
        vec![object(json!({ "tenant": context.tenant }))]
    });
    let search =
        retriever(RetrieverOptions::new(embedder(), vectors.clone(), by_tenant, 5)).expect("valid");
    let mut naming = RetrievalToolOptions::default();
    naming.name = "lookup".to_owned();
    naming.description = "Looks up passages in the help centre.".to_owned();
    let lookup = retrieval_tool(search, naming);
    assert_eq!(lookup.spec().name, "lookup");
    assert_eq!(lookup.spec().description, "Looks up passages in the help centre.");

    let agent = reader(
        vec![
            calls(&[("call-1", "lookup", json!(r#"{"query":"refunds","filter":{"lang":"fr"}}"#))]),
            final_text("Done."),
            calls(&[(
                "call-1",
                "lookup",
                json!(r#"{"query":"refunds","filter":{"lang":null,"stars":5,"public":true}}"#),
            )]),
            final_text("I do not know."),
        ],
        vec![Arc::new(lookup)],
        Vec::new(),
        4,
    );
    // The application sets the context from its authentication, never from the model.
    let first = tool_results(&events(agent.run("Refunds?", tenant("a"))));
    assert_eq!(first[0].kind, ToolResultKind::Value);
    assert_eq!(first[0].output["abstain"], json!(false));
    assert_eq!(
        first[0].output["passages"]
            .as_array()
            .map(|p| p.iter().map(|p| p["id"].clone()).collect::<Vec<_>>()),
        Some(vec![json!("a#0")])
    );

    // The same agent serves the next caller: b's run gets b's clause, never a's.
    let next = tool_results(&events(agent.run("Refunds?", tenant("b"))));
    assert_eq!(next[0].kind, ToolResultKind::Value);
    assert_eq!(next[0].output, json!({ "abstain": true, "passages": [] })); // no b passage has those values
    assert_eq!(
        vectors.filters(),
        [
            filter(json!([{ "tenant": "a" }, { "lang": "fr" }])),
            filter(json!([{ "tenant": "b" }, { "lang": null, "stars": 5, "public": true }])),
        ]
    );
}

/// An embedding adapter whose service is down.
struct Down;

impl EmbeddingPort for Down {
    fn id(&self) -> &str {
        "down"
    }

    fn embed(&self, _: EmbeddingRequest) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        future::ready(Err("the embedding service is unavailable".into())).boxed()
    }
}

/// What the model received from one search, and how many queries reached the store.
fn search(
    mandatory: MandatoryFilter<Option<Tenant>>,
    embedder: Arc<dyn EmbeddingPort>,
    input: &str,
    context: Option<Tenant>,
) -> (ToolResultKind, Value, usize) {
    let vectors = store_returning(two_tenants());
    let search =
        retriever(RetrieverOptions::new(embedder, vectors.clone(), mandatory, 5)).expect("valid");
    let tool = retrieval_tool(search, RetrievalToolOptions::default());
    let agent = reader(
        vec![calls(&[("call-1", "search", json!(input))]), final_text("I do not know.")],
        vec![Arc::new(tool)],
        Vec::new(),
        4,
    );
    let all = events(agent.run("Refunds?", RunOptions::new(context)));
    assert_eq!(stop_reason(&all), ["end"]);
    let result = tool_results(&all).remove(0);
    (result.kind, result.output["code"].clone(), vectors.filters().len())
}

/// given a run without a context, a mandatory filter function that returns no clause, an input
/// that is not { query, filter? } of scalar values, or an embedder that fails, when the model
/// searches, then it receives a tool error (tool_failed or input_invalid), nothing is queried and
/// the run goes on
#[test]
fn failures_reach_the_model_as_tool_errors() {
    let by_tenant = || {
        MandatoryFilter::computed(|context: &Option<Tenant>| {
            context.iter().map(|t| object(json!({ "tenant": t.tenant }))).collect()
        })
    };
    let failed = (ToolResultKind::Error, json!("tool_failed"), 0);

    // The application has no caller to give: the tool fails closed.
    assert_eq!(search(by_tenant(), embedder(), r#"{"query":"q"}"#, None), failed);
    // A filter function that returns no clause would allow everything: it fails closed too.
    let nobody = MandatoryFilter::computed(|_: &Option<Tenant>| Vec::new());
    let a = Some(Tenant { tenant: "a".to_owned() });
    assert_eq!(search(nobody, embedder(), r#"{"query":"q"}"#, a), failed);
    // The model cannot send operators, nested values, lists or other keys.
    let fixed = || MandatoryFilter::Fixed(filter(json!([{ "tenant": "a" }])));
    for input in [
        r#"{"filter":{}}"#,
        r#"{"query":1}"#,
        r#"{"query":"q","extra":true}"#,
        r#"{"query":"q","filter":{"tenant":{"$ne":"a"}}}"#,
        r#"{"query":"q","filter":["a"]}"#,
        r#""q""#,
    ] {
        assert_eq!(
            search(fixed(), embedder(), input, None),
            (ToolResultKind::Error, json!("input_invalid"), 0),
            "{input}"
        );
    }
    // The embedding adapter is down.
    assert_eq!(search(fixed(), Arc::new(Down), r#"{"query":"q"}"#, None), failed);
}
