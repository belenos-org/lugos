// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The provider factory: validates the configuration and performs no I/O until a model is called.

use crate::mapping::errors::ProviderError;
use crate::mapping::messages_request::{MESSAGES_RESERVED, MESSAGES_VERSION, messages_body};
use crate::mapping::messages_stream::MessagesFold;
use crate::mapping::request::{CHAT_RESERVED, JsonObject, MaxTokensField, chat_body};
use crate::mapping::responses_request::{RESPONSES_RESERVED, responses_body};
use crate::mapping::responses_stream::ResponsesFold;
use crate::mapping::stream::{ChatFold, Fold};
use crate::transport::base_url::BaseUrl;
use crate::transport::credentials::{
    BodyOption, CredentialOptions, HeadersOption, ModelOptions, Resolvable, check_body,
};
use crate::transport::http::HttpTransport;
use crate::transport::models::{Embedder, HttpModel, Scope, Transcriber};
use lugos_core::{EmbeddingPort, LugosError, ModelPort, TranscriptionPort};
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
/// The configuration of [`http_provider`]: build it with [`HttpProviderConfig::new`] and assign
/// fields. `api_key` and `headers` are the credentials of every model; a model's own are applied
/// after them. Without `api_key` and without an `authorization` header, requests carry no
/// `Authorization` header. `body` adds fields to every model call's body (chat, Open Responses,
/// Messages); a model's own `body` is applied after it.
#[derive(Clone)]
#[non_exhaustive]
pub struct HttpProviderConfig {
    /// The API root, for example `https://inference.example.com/v1`. Required: there is no
    /// default. Its query, if any, is kept after each path; a fragment is refused.
    pub base_url: String,
    /// The caller's HTTP client and timer: lugos ships none.
    pub transport: Arc<dyn HttpTransport>,
    /// The provider part of model ids (`<name>:<model>`). Default `openai-compatible`.
    pub name: String,
    /// Retries after a network error, 408, 409, 429 or 5xx, unless the error is not retryable.
    /// Default 2.
    pub max_retries: u32,
    /// A number in [0, 1) for retry jitter and multipart boundaries. Default: drawn from a
    /// generator seeded by the operating system.
    pub random: Option<Arc<dyn Fn() -> f64 + Send + Sync>>,
    /// The chat request field that carries `max_output_tokens`. Default `max_tokens`;
    /// `responses` always sends `max_output_tokens`.
    pub max_tokens_field: MaxTokensField,
    /// Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt.
    pub api_key: Option<Resolvable<String>>,
    /// Headers sent with every request, applied after `api_key`.
    pub headers: Option<HeadersOption>,
    /// Fields added to the body of every model call.
    pub body: Option<BodyOption>,
}

impl HttpProviderConfig {
    /// A configuration for the API at `base_url`, reached through `transport`, with every other
    /// field at its default.
    pub fn new(base_url: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            base_url: base_url.into(),
            transport,
            name: "openai-compatible".to_owned(),
            max_retries: 2,
            random: None,
            max_tokens_field: MaxTokensField::MaxTokens,
            api_key: None,
            headers: None,
            body: None,
        }
    }
}

/// The options of an Open Responses model: its [`ModelOptions`], and `reasoning_text`, which
/// keeps and sends back raw reasoning text, outside the 2026-04-24 schema.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct ResponsesOptions {
    /// Credentials and body fields.
    pub model: ModelOptions,
    /// Whether raw reasoning text is kept and sent back.
    pub reasoning_text: bool,
}

/// The options of a Messages model: its [`ModelOptions`], and its required `max_tokens`.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct MessagesOptions {
    /// Credentials and body fields.
    pub model: ModelOptions,
    /// The longest reply, a positive integer: the API needs `max_tokens` and lugos has no default.
    pub max_tokens: u64,
}

/// An adapter for HTTP inference endpoints in three wire formats, from [`http_provider`]. Each
/// model takes optional credentials, and each model call's model optional `body` fields, applied
/// after the provider's for that model only.
#[derive(Clone)]
pub struct HttpProvider {
    config: HttpProviderConfig,
    base: BaseUrl,
    random: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl std::fmt::Debug for HttpProvider {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HttpProvider")
            .field("name", &self.config.name)
            .finish_non_exhaustive()
    }
}

/// Numbers in [0, 1) drawn from a hasher seeded by the operating system: the default `random`.
fn ambient_random() -> Arc<dyn Fn() -> f64 + Send + Sync> {
    let (state, drawn) = (RandomState::new(), AtomicU64::new(0));
    Arc::new(move || {
        let mut hasher = state.build_hasher();
        hasher.write_u64(drawn.fetch_add(1, Ordering::Relaxed));
        (hasher.finish() >> 11) as f64 / (1u64 << 53) as f64
    })
}

/// An adapter for HTTP inference endpoints in three wire formats. It has no default URL, model or
/// key. A `config_invalid` [`LugosError`] for an empty name, or a base URL that is not absolute
/// or has a fragment.
pub fn http_provider(config: HttpProviderConfig) -> Result<HttpProvider, LugosError> {
    if config.name.is_empty() {
        return Err(LugosError::config("httpProvider: name must not be empty"));
    }
    let base = BaseUrl::parse(&config.base_url)?;
    let random = config.random.clone().unwrap_or_else(ambient_random);
    Ok(HttpProvider { config, base, random })
}

/// A model's id checked: `<name>:<model_id>`.
fn id_of(name: &str, model_id: &str) -> Result<String, LugosError> {
    if model_id.is_empty() {
        return Err(LugosError::config("httpProvider: modelId must not be empty"));
    }
    Ok(format!("{name}:{model_id}"))
}

impl HttpProvider {
    /// The scope of one model: the provider's credentials then `credentials`, and `bodies`.
    fn scope(&self, credentials: CredentialOptions, bodies: Vec<BodyOption>) -> Arc<Scope> {
        let config = &self.config;
        let own =
            CredentialOptions { api_key: config.api_key.clone(), headers: config.headers.clone() };
        Arc::new(Scope {
            base: self.base.clone(),
            transport: Arc::clone(&config.transport),
            max_retries: config.max_retries,
            random: Arc::clone(&self.random),
            credentials: vec![own, credentials],
            bodies,
            own: Vec::new(),
        })
    }

    /// The scope of a model call's model: its credentials, and the body fields checked.
    fn model_scope(
        &self,
        options: ModelOptions,
        reserved: &[&str],
    ) -> Result<Arc<Scope>, LugosError> {
        check_body(self.config.body.as_ref(), reserved)?;
        check_body(options.body.as_ref(), reserved)?;
        let bodies = self.config.body.iter().chain(&options.body).cloned().collect();
        Ok(self.scope(
            CredentialOptions { api_key: options.api_key, headers: options.headers },
            bodies,
        ))
    }

    /// A streaming model over `scope`.
    fn model(
        id: String,
        scope: Arc<Scope>,
        path: &'static str,
        reserved: &'static [&'static str],
        body: impl Fn(&serde_json::Value) -> Result<JsonObject, ProviderError> + Send + Sync + 'static,
        fold: impl Fn() -> Box<dyn Fold> + Send + Sync + 'static,
    ) -> Arc<dyn ModelPort> {
        Arc::new(HttpModel {
            id,
            scope,
            path,
            reserved,
            body: Box::new(body),
            fold: Box::new(fold),
        })
    }

    /// A streaming chat model, with id `<name>:<model_id>`. A `config_invalid` [`LugosError`] for
    /// an empty `model_id` or a body field the model sets.
    pub fn chat(
        &self,
        model_id: &str,
        options: ModelOptions,
    ) -> Result<Arc<dyn ModelPort>, LugosError> {
        let id = id_of(&self.config.name, model_id)?;
        let scope = self.model_scope(options, CHAT_RESERVED)?;
        let (model_id, field) = (model_id.to_owned(), self.config.max_tokens_field);
        let body = move |request: &serde_json::Value| chat_body(&model_id, request, field);
        Ok(Self::model(id, scope, "/chat/completions", CHAT_RESERVED, body, || {
            Box::new(ChatFold::default())
        }))
    }

    /// A streaming Open Responses 2026-04-24 model (`POST /responses`), with id
    /// `<name>:<model_id>`; its provider data has `source` `open-responses/<name>`.
    pub fn responses(
        &self,
        model_id: &str,
        options: ResponsesOptions,
    ) -> Result<Arc<dyn ModelPort>, LugosError> {
        let id = id_of(&self.config.name, model_id)?;
        let scope = self.model_scope(options.model, RESPONSES_RESERVED)?;
        let (source, text) =
            (format!("open-responses/{}", self.config.name), options.reasoning_text);
        let (model_id, kept) = (model_id.to_owned(), source.clone());
        let body =
            move |request: &serde_json::Value| Ok(responses_body(&model_id, request, &kept, text));
        let fold = move || -> Box<dyn Fold> { Box::new(ResponsesFold::new(source.clone(), text)) };
        Ok(Self::model(id, scope, "/responses", RESPONSES_RESERVED, body, fold))
    }

    /// A streaming Messages API model, version `2026-10-21` (`POST /messages`), with id
    /// `<name>:<model_id>`; its provider data has `source` `messages/<name>`. A `config_invalid`
    /// [`LugosError`] when `max_tokens` is 0.
    pub fn messages(
        &self,
        model_id: &str,
        options: MessagesOptions,
    ) -> Result<Arc<dyn ModelPort>, LugosError> {
        if options.max_tokens == 0 {
            return Err(LugosError::config(
                "httpProvider: messages needs maxTokens, a positive integer",
            ));
        }
        let id = id_of(&self.config.name, model_id)?;
        let mut scope = self.model_scope(options.model, MESSAGES_RESERVED)?;
        // The version is the wire format, not a credential: it is set after the caller's headers.
        if let Some(scope) = Arc::get_mut(&mut scope) {
            scope.own = vec![("anthropic-version".to_owned(), MESSAGES_VERSION.to_owned())];
        }
        let (source, max_tokens) = (format!("messages/{}", self.config.name), options.max_tokens);
        let (model_id, kept) = (model_id.to_owned(), source.clone());
        let body = move |request: &serde_json::Value| {
            Ok(messages_body(&model_id, request, &kept, max_tokens))
        };
        let fold = move || -> Box<dyn Fold> { Box::new(MessagesFold::new(source.clone())) };
        Ok(Self::model(id, scope, "/messages", MESSAGES_RESERVED, body, fold))
    }

    /// An embedding model (`POST /embeddings`), with id `<name>:<model_id>`.
    pub fn embedding(
        &self,
        model_id: &str,
        credentials: CredentialOptions,
    ) -> Result<Arc<dyn EmbeddingPort>, LugosError> {
        let (id, scope) =
            (id_of(&self.config.name, model_id)?, self.scope(credentials, Vec::new()));
        Ok(Arc::new(Embedder { id, model_id: model_id.to_owned(), scope }))
    }

    /// A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<model_id>`.
    pub fn transcription(
        &self,
        model_id: &str,
        credentials: CredentialOptions,
    ) -> Result<Arc<dyn TranscriptionPort>, LugosError> {
        let (id, scope) =
            (id_of(&self.config.name, model_id)?, self.scope(credentials, Vec::new()));
        Ok(Arc::new(Transcriber { id, model_id: model_id.to_owned(), scope }))
    }
}
