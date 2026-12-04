// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A scripted model.

use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{ModelPort, ModelRequest, ModelStreamPart};
use serde_json::json;
use std::sync::{Mutex, PoisonError};

/// One scripted reply: the parts a single model call yields, in order.
pub type Turn = Vec<ModelStreamPart>;

/// A scripted [`ModelPort`] that also keeps every request it received, in order.
#[derive(Debug)]
pub struct FakeModel {
    id: String,
    script: Vec<Turn>,
    requests: Mutex<Vec<ModelRequest>>,
}

/// A model port that answers each model call with the next turn of `script`, as given: it neither
/// validates nor repairs a turn. A model call past the script yields one `error` part, whose
/// error names the model call and the script's length (the reference throws). Its id is
/// `fake:model` unless [`FakeModel::with_id`] says otherwise. Rust aborts a model call by
/// dropping its stream.
///
/// ```
/// use futures::{StreamExt, executor::block_on};
/// use lugos_core::{ModelPort, ModelRequest, ModelStreamPart};
///
/// let hello = ModelStreamPart::TextDelta { delta: "hello".to_owned() };
/// let model = lugos_testing::fake_model(vec![vec![hello.clone()]]);
/// let parts: Vec<_> = block_on(model.stream(ModelRequest::default()).collect());
/// assert_eq!(parts, [hello]);
/// assert_eq!(model.requests().len(), 1);
/// ```
pub fn fake_model(script: Vec<Turn>) -> FakeModel {
    FakeModel { id: "fake:model".to_owned(), script, requests: Mutex::default() }
}

impl FakeModel {
    /// The same model with the id `id`.
    #[must_use]
    pub fn with_id(mut self, id: &str) -> Self {
        id.clone_into(&mut self.id);
        self
    }

    /// A copy of the requests received so far, in order, the failed ones included.
    pub fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

impl ModelPort for FakeModel {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().unwrap_or_else(PoisonError::into_inner);
        requests.push(request);
        let call = requests.len();
        let turn = self.script.get(call - 1).cloned().unwrap_or_else(|| {
            let (count, message) = (self.script.len(), "has no scripted turn");
            let message =
                format!("fakeModel: model call {call} {message} (the script has {count})");
            vec![ModelStreamPart::Error {
                error: json!({ "name": "Error", "message": message }),
                request_sent: None,
            }]
        });
        stream::iter(turn).boxed()
    }
}
