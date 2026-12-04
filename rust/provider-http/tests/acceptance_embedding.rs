// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/embedding.test.ts
//!
//! FR-P7: embeddings over a hand-written cassette of the OpenAI-compatible wire format, read in
//! place.

mod support;

use futures::executor::block_on;
use lugos_core::{EmbeddingRequest, EmbeddingResponse};
use lugos_provider_http::resolvable;
use serde_json::json;
use std::sync::Arc;
use support::{BASE_URL, Replay, body_of, provider_with};

const MODEL_ID: &str = "bge-multilingual-gemma2";

/// FR-P7: given an embeddings cassette, when embed runs, then the input order is kept and
/// dimensions is passed
#[test]
fn embeddings_in_input_order() {
    let replay = Replay::new("embeddings");
    let model = provider_with(Arc::new(replay.clone()), |config| {
        config.name = "scaleway".to_owned();
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    })
    .embedding(MODEL_ID, Default::default())
    .expect("an embedding model");

    let mut request = EmbeddingRequest::default();
    request.values = vec!["first".to_owned(), "second".to_owned(), "third".to_owned()];
    request.dimensions = Some(3);
    let response = block_on(model.embed(request)).expect("embeddings");

    assert_eq!(model.id(), format!("scaleway:{MODEL_ID}"));
    let sent: Vec<_> =
        replay.requests().iter().map(|request| (request.url.clone(), body_of(request))).collect();
    assert_eq!(
        sent,
        vec![(
            format!("{BASE_URL}/embeddings"),
            json!({
                "model": MODEL_ID,
                "input": ["first", "second", "third"],
                "dimensions": 3,
                "encoding_format": "float",
            }),
        )]
    );
    // The cassette lists the embeddings out of order; they come back in input order.
    assert_eq!(
        response,
        EmbeddingResponse {
            embeddings: vec![vec![0.1, 0.2, 0.3], vec![0.4, 0.5, 0.6], vec![0.7, 0.8, 0.9]],
            input_tokens: Some(6),
        }
    );
}
