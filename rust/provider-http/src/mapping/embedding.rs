// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! An embedding request as an embeddings request body, and the response back in input order.

use crate::mapping::errors::{ProviderError, ProviderErrorCode};
use lugos_core::{EmbeddingRequest, EmbeddingResponse};
use serde_json::{Value, json};

/// The embeddings body for `model_id`: the values in order, as floats; `dimensions` when set.
pub(crate) fn embedding_body(model_id: &str, request: &EmbeddingRequest) -> Value {
    let mut body =
        json!({ "model": model_id, "input": request.values, "encoding_format": "float" });
    if let Some(dimensions) = request.dimensions {
        body["dimensions"] = json!(dimensions);
    }
    body
}

/// The embeddings of a 2xx response body, placed by their `index` (by list order when it is
/// missing), with `prompt_tokens` as the input tokens. A [`ProviderError`] unless there is
/// exactly one vector of numbers for each of the `count` values.
pub(crate) fn embedding_response_of(
    status: u16,
    value: &Value,
    count: usize,
) -> Result<EmbeddingResponse, ProviderError> {
    let invalid = |reason: String| {
        let message = format!("Invalid embeddings response: {reason}");
        ProviderError::new(ProviderErrorCode::ProviderError, status, message)
    };
    let data = value["data"].as_array().map_or(&[][..], Vec::as_slice);
    if data.len() != count {
        return Err(invalid(format!("{} embeddings for {count} values", data.len())));
    }
    let mut embeddings: Vec<Option<Vec<f64>>> = vec![None; count];
    for (position, item) in data.iter().enumerate() {
        let vector: Option<Vec<f64>> = item["embedding"]
            .as_array()
            .and_then(|numbers| numbers.iter().map(Value::as_f64).collect());
        let Some(vector) = vector else {
            return Err(invalid("an embedding is not numbers".to_owned()));
        };
        let index =
            item.get("index").filter(|index| index.is_number()).cloned().unwrap_or(json!(position));
        match index.as_u64().and_then(|at| embeddings.get_mut(usize::try_from(at).ok()?)) {
            Some(slot @ None) => *slot = Some(vector),
            _ => return Err(invalid(format!("index {index} is out of range or repeated"))),
        }
    }
    let input_tokens = value["usage"]["prompt_tokens"].as_u64();
    Ok(EmbeddingResponse { embeddings: embeddings.into_iter().flatten().collect(), input_tokens })
}
