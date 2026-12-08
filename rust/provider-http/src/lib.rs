// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The lugos model port over HTTP; the caller brings the transport (ADR 0018, section 7).
//!
//! lugos ships no HTTP client: the caller implements [`HttpTransport`] over the client and the
//! runtime of its choice, with `send` and `sleep`. A response's body is read as it arrives, so a
//! stream of server-sent events is folded while the server writes it. [`http_provider`] builds the
//! models over it: chat completions, Open Responses and Messages, embeddings and transcription.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod mapping;
mod transport;

pub use mapping::errors::{ProviderError, ProviderErrorCode};
pub use mapping::request::{JsonObject, MaxTokensField};
pub use transport::credentials::{
    BodyOption, CredentialOptions, HeadersOption, ModelOptions, Resolvable, Supplied, resolvable,
};
pub use transport::http::{HttpBody, HttpRequest, HttpResponse, HttpTransport};
pub use transport::provider::{
    HttpProvider, HttpProviderConfig, MessagesOptions, ResponsesOptions, http_provider,
};
#[cfg(feature = "ureq")]
pub use transport::ureq::UreqTransport;

/// The hand-written pieces of the transport: not part of the public API, and free to change in any
/// release. They are reachable for their implementation tests (server-sent events, base64,
/// multipart, base-URL joining, retries; FR-LANG45).
#[doc(hidden)]
pub mod internal {
    pub use crate::mapping::retry::retry_delay;
    pub use crate::transport::base_url::BaseUrl;
    pub use crate::transport::base64::{base64, base64url};
    pub use crate::transport::http::{Attempt, Failed, post};
    pub use crate::transport::multipart::{FormPart, boundary, content_type, encode_form};
    pub use crate::transport::sse::{SseEvent, SseParser, events};
}
