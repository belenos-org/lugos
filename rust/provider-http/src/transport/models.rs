// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The ports over HTTP: the three streaming models, read as server-sent events through a fold of
//! the mapping layer, and the embedding and transcription models, answered in JSON.

use crate::mapping::embedding::{embedding_body, embedding_response_of};
use crate::mapping::errors::{ProviderError, ProviderErrorCode, error_from_response};
use crate::mapping::request::JsonObject;
use crate::mapping::stream::Fold;
use crate::mapping::transcription::{
    file_name_of, transcription_fields, transcription_response_of,
};
use crate::mapping::usage::error_part;
use crate::transport::base_url::BaseUrl;
use crate::transport::credentials::{
    BodyOption, CredentialOptions, Refused, body_for, headers_for, set_header,
};
use crate::transport::http::{Attempt, Failed, post};
use crate::transport::multipart::{FormPart, boundary, content_type, encode_form};
use crate::transport::sse::events;
use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream, StreamExt, TryStreamExt};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, HttpRequest, HttpResponse,
    HttpTransport, ModelPort, ModelRequest, ModelStreamPart, TranscriptionPort,
    TranscriptionRequest, TranscriptionResponse,
};
use serde_json::Value;
use std::sync::Arc;

/// The resolved configuration every request of one model uses.
pub(crate) struct Scope {
    pub(crate) base: BaseUrl,
    pub(crate) transport: Arc<dyn HttpTransport>,
    pub(crate) max_retries: u32,
    pub(crate) random: Arc<dyn Fn() -> f64 + Send + Sync>,
    /// The provider's credentials, then a model's overrides: later sources win.
    pub(crate) credentials: Vec<CredentialOptions>,
    /// The caller's body fields of model calls: the provider's, then a model's.
    pub(crate) bodies: Vec<BodyOption>,
    /// Headers of the adapter's own, set after the caller's: a wire format's version.
    pub(crate) own: Vec<(String, String)>,
}

/// What a post sends: a model call's fields with the names the caller's may not set, or bytes of
/// a content type.
#[derive(Clone)]
enum Body {
    Model(JsonObject, &'static [&'static str]),
    Bytes(Vec<u8>, String),
}

/// The failure of an attempt: no response, or a response that is not 2xx. A 3xx fails the same
/// at every attempt, whatever its body or headers say: never retried, as in the reference (ADR
/// 0026, section 10). No transport of lugos follows it.
fn classify(attempt: Attempt) -> (Refused, bool) {
    let error = match attempt.cause {
        Some(cause) => {
            let mut error =
                ProviderError::new(ProviderErrorCode::ProviderError, 0, cause.to_string());
            error.source = Some(cause);
            error
        }
        None if (300..400).contains(&attempt.status) => {
            let message = format!("Redirect refused: HTTP {}", attempt.status);
            let mut error =
                ProviderError::new(ProviderErrorCode::ProviderError, attempt.status, message);
            error.retryable = false;
            error
        }
        None => {
            error_from_response(attempt.status, &attempt.body, attempt.no_retry.then_some(false))
        }
    };
    let retryable = error.retryable;
    (Refused::Provider(error), retryable)
}

/// Posts `body` to the path, accepting `accept`, with the credentials and body fields resolved
/// at every attempt; the first 2xx response, or the failure of the last attempt.
async fn post_body(
    scope: &Arc<Scope>,
    path: &str,
    body: Body,
    accept: &str,
) -> Result<HttpResponse, Failed<Refused>> {
    let url = scope.base.join(path);
    let build = || {
        let (scope, body, url, accept) =
            (Arc::clone(scope), body.clone(), url.clone(), accept.to_owned());
        async move {
            let (bytes, kind) = match body {
                Body::Model(fields, reserved) => (
                    body_for(&scope.bodies, &fields, reserved).await?,
                    "application/json".to_owned(),
                ),
                Body::Bytes(bytes, kind) => (bytes, kind),
            };
            let mut headers = headers_for(&scope.credentials).await.map_err(Refused::Provider)?;
            set_header(&mut headers, "content-type", &kind);
            set_header(&mut headers, "accept", &accept);
            for (name, value) in &scope.own {
                set_header(&mut headers, name, value);
            }
            Ok(HttpRequest { method: "POST".to_owned(), url, headers, body: bytes })
        }
    };
    post(&*scope.transport, scope.max_retries, &*scope.random, build, classify).await
}

/// The error of a body that could not be read.
fn unread(cause: BoxError) -> ProviderError {
    let mut error = ProviderError::new(ProviderErrorCode::ProviderError, 0, cause.to_string());
    error.source = Some(cause);
    error
}

/// The parts of a response's events folded by `fold`. A body that cannot be read and an `error`
/// part each end the stream with one `error` part.
fn folded(response: HttpResponse, fold: impl Fold) -> BoxStream<'static, ModelStreamPart> {
    let status = response.status;
    stream::unfold(Some((events(response.body), fold)), move |state| async move {
        let (mut events, mut fold) = state?;
        loop {
            if fold.finished() {
                return Some((fold.end(), None));
            }
            let mut parts = match events.next().await {
                None => return Some((fold.end(), None)),
                Some(Err(cause)) => return Some((vec![error_part(&unread(cause))], None)),
                Some(Ok(event)) => fold.read(&event.data, status),
            };
            if let Some(at) =
                parts.iter().position(|part| matches!(part, ModelStreamPart::Error { .. }))
            {
                parts.truncate(at + 1);
                return Some((parts, None));
            }
            if !parts.is_empty() {
                return Some((parts, Some((events, fold))));
            }
        }
    })
    .flat_map(stream::iter)
    .boxed()
}

/// The body of a request in its JSON form, or the error of a request the wire format cannot
/// carry.
pub(crate) type BodyOf = Box<dyn Fn(&Value) -> Result<JsonObject, ProviderError> + Send + Sync>;

/// A streaming model: one POST of its body to `path`, read as server-sent events through the
/// fold `fold` makes. Nothing is sent before its stream is polled.
pub(crate) struct HttpModel {
    pub(crate) id: String,
    pub(crate) scope: Arc<Scope>,
    pub(crate) path: &'static str,
    pub(crate) reserved: &'static [&'static str],
    pub(crate) body: BodyOf,
    pub(crate) fold: Box<dyn Fn() -> Box<dyn Fold> + Send + Sync>,
}

impl Fold for Box<dyn Fold> {
    fn read(&mut self, data: &str, status: u16) -> Vec<ModelStreamPart> {
        (**self).read(data, status)
    }

    fn finished(&self) -> bool {
        (**self).finished()
    }

    fn end(&mut self) -> Vec<ModelStreamPart> {
        (**self).end()
    }
}

impl ModelPort for HttpModel {
    fn id(&self) -> &str {
        &self.id
    }

    /// A request the wire format cannot carry yields one `error` part, sent nothing and not
    /// charged.
    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let fields = match (self.body)(&serde_json::to_value(&request).unwrap_or(Value::Null)) {
            Ok(fields) => fields,
            Err(error) => {
                let part =
                    ModelStreamPart::Error { error: error.to_value(), request_sent: Some(false) };
                return stream::iter([part]).boxed();
            }
        };
        let (scope, path, fold) = (Arc::clone(&self.scope), self.path, (self.fold)());
        let body = Body::Model(fields, self.reserved);
        stream::once(
            async move { (post_body(&scope, path, body, "text/event-stream").await, fold) },
        )
        .flat_map(|(posted, fold)| match posted {
            Ok(response) => folded(response, fold),
            Err(Failed { failure, request_sent }) => {
                let part = ModelStreamPart::Error {
                    error: failure.to_value(),
                    request_sent: Some(request_sent),
                };
                stream::iter([part]).boxed()
            }
        })
        .boxed()
    }
}

/// Posts like `post_body`, then reads the 2xx body as JSON: its status and value. The error of a
/// failure or of a body that is not JSON.
async fn post_for_json(
    scope: &Arc<Scope>,
    path: &str,
    body: Body,
) -> Result<(u16, Value), BoxError> {
    let response = post_body(scope, path, body, "application/json")
        .await
        .map_err(|failed| failed.failure.boxed())?;
    let status = response.status;
    let chunks: Vec<Vec<u8>> = response.body.try_collect().await.map_err(unread)?;
    serde_json::from_slice(&chunks.concat()).map(|value| (status, value)).map_err(|cause| {
        let mut error =
            ProviderError::new(ProviderErrorCode::ProviderError, status, "Invalid JSON response");
        error.source = Some(cause.into());
        error.into()
    })
}

/// An embedding model.
pub(crate) struct Embedder {
    pub(crate) id: String,
    pub(crate) model_id: String,
    pub(crate) scope: Arc<Scope>,
}

impl EmbeddingPort for Embedder {
    fn id(&self) -> &str {
        &self.id
    }

    fn embed(
        &self,
        request: EmbeddingRequest,
    ) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        async move {
            let body = embedding_body(&self.model_id, &request).to_string().into_bytes();
            let json = Body::Bytes(body, "application/json".to_owned());
            let (status, value) = post_for_json(&self.scope, "/embeddings", json).await?;
            Ok(embedding_response_of(status, &value, request.values.len())?)
        }
        .boxed()
    }
}

/// The media type of the file part, as a form gives it: in lower case, and
/// `application/octet-stream` when none is given.
fn media_type_of(given: &str) -> String {
    if given.is_empty() {
        "application/octet-stream".to_owned()
    } else {
        given.to_ascii_lowercase()
    }
}

/// A speech-to-text model.
pub(crate) struct Transcriber {
    pub(crate) id: String,
    pub(crate) model_id: String,
    pub(crate) scope: Arc<Scope>,
}

impl TranscriptionPort for Transcriber {
    fn id(&self) -> &str {
        &self.id
    }

    fn transcribe(
        &self,
        request: TranscriptionRequest,
    ) -> BoxFuture<'_, Result<TranscriptionResponse, BoxError>> {
        async move {
            let parts: Vec<FormPart> = transcription_fields(&self.model_id, &request)
                .into_iter()
                .map(|(name, value)| match value {
                    Some(value) => FormPart::Text { name: name.to_owned(), value },
                    None => FormPart::File {
                        name: name.to_owned(),
                        filename: file_name_of(&request.media_type),
                        media_type: media_type_of(&request.media_type),
                        bytes: request.audio.clone(),
                    },
                })
                .collect();
            let boundary = boundary(&*self.scope.random);
            let form = Body::Bytes(encode_form(&parts, &boundary), content_type(&boundary));
            let (status, value) = post_for_json(&self.scope, "/audio/transcriptions", form).await?;
            Ok(transcription_response_of(status, &value)?)
        }
        .boxed()
    }
}
