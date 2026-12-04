// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/embed-texts.test.ts
//!
//! User task: turn texts into vectors through an embeddings endpoint (`POST /embeddings`), for
//! retrieval for example. `provider.embedding(model_id, credentials)` is an `EmbeddingPort`:
//! `embed` returns one vector per value, in input order, and fails with a `ProviderError` when
//! the exchange fails. A Rust embedding call is aborted by dropping its future (divergence D-3),
//! so the reference's aborted-signal check has no counterpart.

mod support;

use futures::executor::block_on;
use lugos_core::{BoxError, EmbeddingRequest, EmbeddingResponse};
use lugos_provider_http::{
    CredentialOptions, HttpProvider, ProviderError, ProviderErrorCode, Supplied, resolvable,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Scripted, body_of, header_of, provider_with, reply};

const BASE_URL: &str = "https://inference.example.com/v1";

/// An embeddings endpoint answering `status` with the JSON `answer`, and keeping each request.
fn endpoint(status: u16, answer: &Value) -> Scripted {
    let headers = [("content-type", "application/json")];
    Scripted::new(vec![reply(status, &headers, &answer.to_string())])
}

/// A provider at `BASE_URL` over `transport`, with `edit` applied to its configuration.
fn provider(
    transport: &Scripted,
    edit: impl FnOnce(&mut lugos_provider_http::HttpProviderConfig),
) -> HttpProvider {
    provider_with(Arc::new(transport.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn texts(values: &[&str]) -> EmbeddingRequest {
    let mut request = EmbeddingRequest::default();
    request.values = values.iter().map(|value| (*value).to_owned()).collect();
    request
}

/// The provider error an embedding failed with.
fn failure(result: Result<EmbeddingResponse, BoxError>) -> ProviderError {
    let error = result.expect_err("embed fails");
    let error: Box<ProviderError> = error.downcast().expect("a ProviderError");
    *error
}

/// given three texts, a dimension and a model with its own key, when embed runs, then the body
/// lists the values in order with dimensions as floats, the model key wins with JSON content type
/// and accept, and the vectors come back in input order whatever the order of the response, with
/// the reported prompt tokens
#[test]
fn values_in_order_with_the_model_key() {
    let transport = endpoint(
        200,
        &json!({
            "data": [
                { "index": 2, "embedding": [0.3, 0.3] },
                { "index": 0, "embedding": [0.1, 0.1] },
                { "index": 1, "embedding": [0.2, 0.2] },
            ],
            "usage": { "prompt_tokens": 9, "total_tokens": 12 },
        }),
    );
    let provider = provider(&transport, |config| {
        config.name = "p".to_owned();
        config.api_key = Some(resolvable(|| async { Ok("application-key".to_owned()) }));
        config.headers = Some(Supplied::Value(vec![
            ("content-type".to_owned(), "text/plain".to_owned()),
            ("accept".to_owned(), "text/html".to_owned()),
        ]));
    });
    let mut credentials = CredentialOptions::default();
    credentials.api_key = Some(resolvable(|| async { Ok("personal-key".to_owned()) }));
    let embedder = provider.embedding("embedder", credentials).expect("an embedding model");

    let mut request = texts(&["first", "second", "third"]);
    request.dimensions = Some(2);
    let response = block_on(embedder.embed(request)).expect("embeddings");

    assert_eq!(embedder.id(), "p:embedder");
    assert_eq!(response.embeddings, vec![vec![0.1, 0.1], vec![0.2, 0.2], vec![0.3, 0.3]]);
    assert_eq!(response.input_tokens, Some(9));
    let requests = transport.requests();
    assert_eq!(requests[0].url, format!("{BASE_URL}/embeddings"));
    assert_eq!(
        body_of(&requests[0]),
        json!({
            "model": "embedder",
            "input": ["first", "second", "third"],
            "dimensions": 2,
            "encoding_format": "float",
        })
    );
    assert_eq!(header_of(&requests[0], "authorization").as_deref(), Some("Bearer personal-key"));
    assert_eq!(header_of(&requests[0], "content-type").as_deref(), Some("application/json"));
    assert_eq!(header_of(&requests[0], "accept").as_deref(), Some("application/json"));
}

/// given no dimension and a response without usage or indexes, when embed runs, then no
/// dimensions are sent, the list order is kept and usage is absent
#[test]
fn no_dimension_and_list_order() {
    let transport = endpoint(200, &json!({ "data": [{ "embedding": [1] }, { "embedding": [2] }] }));

    let response = block_on(
        provider(&transport, |_| {})
            .embedding("e", CredentialOptions::default())
            .expect("an embedding model")
            .embed(texts(&["a", "b"])),
    )
    .expect("embeddings");

    assert_eq!(
        response,
        EmbeddingResponse { embeddings: vec![vec![1.0], vec![2.0]], input_tokens: None }
    );
    let requests = transport.requests();
    assert_eq!(requests.len(), 1);
    assert!(body_of(&requests[0]).get("dimensions").is_none());
}

/// given a response without exactly one vector of numbers per value, an endpoint error, an
/// aborted signal or a key that cannot be read, when embed runs, then it rejects with a
/// ProviderError, with the abort reason, or with credentials_unavailable without sending anything
#[test]
fn malformed_refused_and_unreadable_key() {
    let malformed = [
        json!({}),
        json!({ "data": [{ "index": 0, "embedding": [1] }] }),
        json!({ "data": [{ "index": 0, "embedding": [1] }, { "index": 0, "embedding": [2] }] }),
        json!({ "data": [{ "embedding": [1] }, { "embedding": ["x"] }] }),
        json!({ "data": [{ "embedding": "AAAA" }, { "embedding": "AAAA" }] }),
        json!({ "data": [{ "index": 0, "embedding": [1] }, { "index": 2, "embedding": [2] }] }),
    ];
    for body in &malformed {
        let transport = endpoint(200, body);
        let embedder = provider(&transport, |_| {})
            .embedding("e", CredentialOptions::default())
            .expect("an embedding model");
        let error = failure(block_on(embedder.embed(texts(&["a", "b"]))));
        assert_eq!(
            (error.status, error.code, error.retryable),
            (200, ProviderErrorCode::ProviderError, false),
            "{body}"
        );
    }

    let refused = endpoint(401, &json!({ "error": { "message": "invalid key", "type": "auth" } }));
    let embedder = provider(&refused, |_| {})
        .embedding("e", CredentialOptions::default())
        .expect("an embedding model");
    let error = failure(block_on(embedder.embed(texts(&["a"]))));
    assert_eq!(
        (error.status, error.provider_code.as_deref(), error.retryable),
        (401, Some("auth"), false)
    );

    // The aborted signal of the reference has no counterpart (divergence D-3).
    let transport = endpoint(200, &json!({ "data": [] }));
    let mut credentials = CredentialOptions::default();
    credentials.api_key = Some(resolvable(|| async { Err::<String, BoxError>("no token".into()) }));
    let no_key = provider(&transport, |_| {}).embedding("e", credentials).expect("a model");
    let error = failure(block_on(no_key.embed(texts(&["a"]))));
    assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
    assert!(transport.requests().is_empty());
}
