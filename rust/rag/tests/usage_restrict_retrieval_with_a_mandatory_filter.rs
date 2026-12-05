// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts
//!
//! Task: make sure a retrieval only ever returns passages the user may read. These tests show
//! that the mandatory filter holds even when the vector store ignores it, when the caller adds
//! clauses, when the filter value changes later, and when the context is missing.

mod support;

use futures::executor::block_on;
use lugos_core::{EmbeddingPort, ErrorCode, Filter, FilterClause, VectorHit};
use lugos_rag::{MandatoryFilter, RetrieveOptions, RetrieverOptions, retriever};
use lugos_testing::{hash_embedder, seeded_random};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{error_of, filter, object, store_returning};

fn embedder() -> Arc<dyn EmbeddingPort> {
    Arc::new(hash_embedder(8).expect("valid"))
}

/// The rule, written out: every key of every clause is a key of the metadata, with a strictly
/// equal value (numbers by value, a boolean never a number).
fn holds(metadata: &Map<String, Value>, filter: &[FilterClause]) -> bool {
    filter.iter().all(|clause| {
        clause.iter().all(|(key, value)| match (metadata.get(key), value) {
            (Some(Value::Number(a)), Value::Number(b)) => a.as_f64() == b.as_f64(),
            (Some(found), wanted) => found == wanted,
            (None, _) => false,
        })
    })
}

/// FR-R1: given 500 seeded cases of mandatory and caller filters (conflicting keys, __proto__,
/// missing keys, null values) over a vector port that ignores filters, and an empty mandatory
/// filter, when the retriever runs or is created, then every returned passage satisfies every
/// mandatory clause and the empty mandatory filter throws LugosConfigError
#[test]
fn no_passage_ever_breaks_the_mandatory_filter() {
    let mut random = seeded_random(20_261_130);
    let keys = ["status", "tenant", "__proto__", "lang"];
    let values = [json!("published"), json!("draft"), json!(null), json!(0), json!(false)];
    let clause = |random: &mut lugos_testing::SeededRandom| -> FilterClause {
        (0..random.int(1, 2))
            .map(|_| {
                let key = random.pick(&keys).expect("keys");
                ((*key).to_owned(), random.pick(&values).expect("values").clone())
            })
            .collect()
    };
    let (mut leaks, mut misrouted) = (Vec::new(), Vec::new());
    let (mut offered, mut returned) = (0, 0);

    for index in 0..500 {
        let mut hits = Vec::new();
        for at in 0..12 {
            let mut metadata = Map::new();
            for key in keys {
                if random.next_float() < 0.8 {
                    metadata.insert(key.to_owned(), random.pick(&values).expect("values").clone());
                }
            }
            hits.push(VectorHit {
                id: format!("doc-{at}#0"),
                document_id: format!("doc-{at}"),
                content: format!("Passage {at}."),
                metadata,
                similarity: random.next_float(),
            });
        }
        let mandatory: Filter = (0..random.int(1, 2)).map(|_| clause(&mut random)).collect();
        let extra: Filter = (0..random.int(0, 2)).map(|_| clause(&mut random)).collect();
        let vectors = store_returning(hits.clone());
        let top_k = usize::try_from(random.int(1, 12)).expect("positive");
        let options = RetrieverOptions::new(
            embedder(),
            vectors.clone(),
            MandatoryFilter::Fixed(mandatory.clone()),
            top_k,
        );
        let search = retriever(options).expect("valid");

        let mut retrieve = RetrieveOptions::<()>::default();
        retrieve.filter = extra.clone();
        let retrieval = block_on(search.retrieve("Which passage?", retrieve)).expect("retrieved");

        offered += hits.iter().filter(|hit| !holds(&hit.metadata, &mandatory)).count();
        returned += retrieval.passages.len();
        for passage in &retrieval.passages {
            let source = hits.iter().find(|hit| hit.id == passage.id);
            if !source.is_some_and(|hit| holds(&hit.metadata, &mandatory)) {
                leaks.push(format!("case {index}: {} breaks {mandatory:?}", passage.id));
            }
        }
        // The store receives the mandatory clauses first, then the caller's, never merged.
        let expected: Filter = mandatory.iter().chain(&extra).cloned().collect();
        if vectors.filters().first() != Some(&expected) {
            misrouted
                .push(format!("case {index}: the store did not receive the concatenated clauses"));
        }
    }

    assert_eq!(leaks, Vec::<String>::new());
    assert_eq!(misrouted, Vec::<String>::new());
    assert!(offered > 500, "the store did offer passages to leak: {offered}");
    assert!(returned > 50, "and the retriever did return passages: {returned}");

    for empty in [json!([]), json!([{}])] {
        let options = RetrieverOptions::new(
            embedder(),
            store_returning(Vec::new()),
            MandatoryFilter::<()>::Fixed(filter(empty)),
            3,
        );
        assert_eq!(retriever(options).err().expect("refused").code, ErrorCode::ConfigInvalid);
    }
}

struct Tenant {
    tenant: String,
}

/// given one retriever shared by all tenants, its mandatory filter computed from the caller's
/// context, when tenants a, b and a again retrieve, then each gets only its own passages; without
/// a context, or when the function returns an empty filter, the retrieval rejects with
/// LugosConfigError
#[test]
fn a_mandatory_filter_computed_from_the_context() {
    let hit = |id: &str, tenant: &str, similarity: f64| VectorHit {
        id: format!("{id}#0"),
        document_id: id.to_owned(),
        content: format!("{}.", id.to_uppercase()),
        metadata: object(json!({ "tenant": tenant })),
        similarity,
    };
    let vectors = store_returning(vec![hit("a", "a", 0.9), hit("b", "b", 0.8)]);
    let by_tenant = MandatoryFilter::<Tenant>::computed(|context: &Tenant| {
        vec![object(json!({ "tenant": context.tenant }))]
    });
    let search =
        retriever(RetrieverOptions::new(embedder(), vectors.clone(), by_tenant, 5)).expect("valid");

    // One retriever for the whole application: each retrieval applies its own caller's filter.
    let ids_for = |tenant: &str| -> Vec<String> {
        let mut options = RetrieveOptions::default();
        options.context = Some(Arc::new(Tenant { tenant: tenant.to_owned() }));
        let retrieval = block_on(search.retrieve("Anything?", options)).expect("retrieved");
        retrieval.passages.into_iter().map(|passage| passage.id).collect()
    };
    assert_eq!(ids_for("a"), ["a#0"]);
    assert_eq!(ids_for("b"), ["b#0"]);
    assert_eq!(ids_for("a"), ["a#0"]);

    let error =
        block_on(search.retrieve("Anything?", RetrieveOptions::default())).expect_err("no context");
    assert_eq!(error_of(&error).code, ErrorCode::ConfigInvalid);
    let nobody = MandatoryFilter::<Tenant>::computed(|_: &Tenant| Vec::new());
    let nobody =
        retriever(RetrieverOptions::new(embedder(), vectors.clone(), nobody, 5)).expect("valid");
    let mut options = RetrieveOptions::default();
    options.context = Some(Arc::new(Tenant { tenant: "a".to_owned() }));
    let error = block_on(nobody.retrieve("Anything?", options)).expect_err("empty filter");
    assert_eq!(error_of(&error).code, ErrorCode::ConfigInvalid);
    // The store saw each tenant's clause in turn; the failed retrievals queried nothing.
    let tenant = |name: &str| vec![object(json!({ "tenant": name }))];
    assert_eq!(vectors.filters(), [tenant("a"), tenant("b"), tenant("a")]);
}

/// given a fixed mandatory filter whose object the application changes after creating the
/// retriever, when it retrieves, then the retriever still applies the filter it was given
///
/// The retriever owns its filter: the application's own value can change without reaching it.
#[test]
fn a_filter_changed_later_does_not_reach_the_retriever() {
    let hit = |id: &str, status: &str, similarity: f64| VectorHit {
        id: format!("{id}#0"),
        document_id: id.to_owned(),
        content: format!("{}.", id.to_uppercase()),
        metadata: object(json!({ "status": status })),
        similarity,
    };
    let vectors = store_returning(vec![hit("p", "published", 0.9), hit("d", "draft", 0.8)]);
    let mut clause = object(json!({ "status": "published" }));
    let fixed = MandatoryFilter::Fixed(vec![clause.clone()]);
    let search = retriever(RetrieverOptions::new(embedder(), vectors, fixed, 5)).expect("valid");

    clause.insert("status".to_owned(), json!("draft"));
    let retrieval = block_on(search.retrieve("Anything?", RetrieveOptions::<()>::default()))
        .expect("retrieved");

    let ids: Vec<&str> = retrieval.passages.iter().map(|passage| passage.id.as_str()).collect();
    assert_eq!(ids, ["p#0"]);
}
