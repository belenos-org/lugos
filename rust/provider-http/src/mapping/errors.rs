// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Provider failures as values: HTTP statuses and error envelopes become a [`ProviderError`].

use lugos_core::BoxError;
use serde_json::{Map, Value, json};
use std::error::Error;
use std::fmt;

/// The code of a [`ProviderError`]: `credentials_unavailable` when the caller's credentials could
/// not be resolved; `mapping_unsupported` when the wire format cannot carry a part of the request
/// (ADR 0025, section 4); the four codes a wire format signals (ADR 0015, section 5);
/// `provider_error` for any other failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[non_exhaustive]
pub enum ProviderErrorCode {
    /// Any other failure.
    #[default]
    ProviderError,
    /// The caller's credentials or body fields could not be resolved; no request was sent.
    CredentialsUnavailable,
    /// The wire format cannot carry a part of the request; no request was sent.
    MappingUnsupported,
    /// The prompt is longer than the model's context.
    ContextOverflow,
    /// Too many requests: a later attempt may succeed.
    RateLimited,
    /// A quota or spend limit is reached.
    QuotaExceeded,
    /// The provider is overloaded: a later attempt may succeed.
    Overloaded,
}

const CODES: [(ProviderErrorCode, &str); 7] = [
    (ProviderErrorCode::ProviderError, "provider_error"),
    (ProviderErrorCode::CredentialsUnavailable, "credentials_unavailable"),
    (ProviderErrorCode::MappingUnsupported, "mapping_unsupported"),
    (ProviderErrorCode::ContextOverflow, "context_overflow"),
    (ProviderErrorCode::RateLimited, "rate_limited"),
    (ProviderErrorCode::QuotaExceeded, "quota_exceeded"),
    (ProviderErrorCode::Overloaded, "overloaded"),
];

impl ProviderErrorCode {
    /// The reference's string for this code.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        CODES.iter().find(|(code, _)| *code == self).map_or("provider_error", |(_, text)| text)
    }

    /// The code `text` names, if any.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        CODES.iter().find(|(_, name)| *name == text).map(|(code, _)| *code)
    }
}

/// Whether a failure with this status is worth retrying. Status 0 means no HTTP response.
pub(crate) fn is_retryable_status(status: u16) -> bool {
    matches!(status, 0 | 408 | 409 | 429) || status >= 500
}

/// A failed exchange with the provider: carried by a stream's `error` part (as the JSON
/// [`ProviderError::to_value`] gives), returned by `embed` and `transcribe`. `code` is
/// `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded` when the wire format
/// signals it, `credentials_unavailable` when the caller's credentials could not be resolved and
/// `mapping_unsupported` when the wire format cannot carry a part of the request (no request was
/// sent in either case), else `provider_error`. `status` is the HTTP status, or 0 when no response
/// arrived. `provider_code` is the provider's own error code or type, when it sent one.
/// `retryable` tells whether a later attempt may succeed: true for `rate_limited` and
/// `overloaded`, false for the other signalled codes, for credentials and for a mapping, else by
/// status; a response with `x-should-retry: false` is never retryable.
#[derive(Debug)]
#[non_exhaustive]
pub struct ProviderError {
    /// The stable code.
    pub code: ProviderErrorCode,
    /// The HTTP status, or 0.
    pub status: u16,
    /// What went wrong.
    pub message: String,
    /// The provider's own code or type.
    pub provider_code: Option<String>,
    /// Whether a later attempt may succeed.
    pub retryable: bool,
    /// The error that caused this one.
    pub source: Option<BoxError>,
}

impl ProviderError {
    /// An error with `code`, `status` and `message`, its `retryable` derived from them.
    pub fn new(code: ProviderErrorCode, status: u16, message: impl Into<String>) -> Self {
        let retryable = match code {
            ProviderErrorCode::RateLimited | ProviderErrorCode::Overloaded => true,
            ProviderErrorCode::ProviderError => is_retryable_status(status),
            _ => false,
        };
        Self { code, status, message: message.into(), provider_code: None, retryable, source: None }
    }

    /// The JSON form a stream's `error` part carries: `name` (`ProviderError`), `message`,
    /// `code`, `status`, `retryable` and `providerCode` when set.
    #[must_use]
    pub fn to_value(&self) -> Value {
        let mut value = json!({
            "name": "ProviderError",
            "message": self.message,
            "code": self.code.as_str(),
            "status": self.status,
            "retryable": self.retryable,
        });
        if let (Some(code), Some(object)) = (&self.provider_code, value.as_object_mut()) {
            object.insert("providerCode".to_owned(), json!(code));
        }
        value
    }

    /// The error a stream's `error` part carries, when it is a provider error's JSON form.
    #[must_use]
    pub fn from_value(value: &Value) -> Option<Self> {
        if value.get("name")?.as_str()? != "ProviderError" {
            return None;
        }
        let code = ProviderErrorCode::parse(value.get("code")?.as_str()?)?;
        let status = u16::try_from(value.get("status")?.as_u64()?).ok()?;
        let mut error = Self::new(code, status, value.get("message")?.as_str()?);
        error.retryable = value.get("retryable")?.as_bool()?;
        error.provider_code = text(value.get("providerCode"));
        Some(error)
    }
}

impl fmt::Display for ProviderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code.as_str(), self.message)
    }
}

impl Error for ProviderError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        self.source.as_deref().map(|source| source as &(dyn Error + 'static))
    }
}

/// A non-empty string, or `None`.
fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

/// The code an envelope signals, in this order: a quota or spend limit, a context overflow, a
/// rate limit (or status 429), an overload (or status 529). Its `code`, `type` and
/// `details.error_code` are read apart (ADR 0015, section 5).
fn code_of(status: u16, envelope: &Map<String, Value>) -> ProviderErrorCode {
    let names = [text(envelope.get("code")), text(envelope.get("type"))];
    let named = |codes: &[&str]| names.iter().flatten().any(|name| codes.contains(&name.as_str()));
    let spend = names.iter().flatten().any(|name| name.ends_with("_spend_limit_exceeded"));
    let detail = envelope.get("details").and_then(|details| details.get("error_code"));
    if named(&["insufficient_quota"])
        || spend
        || detail == Some(&json!("enforced_spend_limit_reached"))
    {
        return ProviderErrorCode::QuotaExceeded;
    }
    let message = text(envelope.get("message")).unwrap_or_default();
    let too_long =
        message.get(..18).is_some_and(|start| start.eq_ignore_ascii_case("prompt is too long"));
    if named(&["context_length_exceeded"]) || (status == 400 && too_long) {
        return ProviderErrorCode::ContextOverflow;
    }
    if status == 429 || named(&["rate_limit_error", "rate_limit_exceeded", "too_many_requests"]) {
        return ProviderErrorCode::RateLimited;
    }
    if status == 529 || named(&["overloaded_error", "server_is_overloaded"]) {
        return ProviderErrorCode::Overloaded;
    }
    ProviderErrorCode::ProviderError
}

/// The error object of `{ error: { message, type, code } }` or of the legacy
/// `{ object: 'error', … }`.
fn envelope_of(value: &Value) -> Option<&Map<String, Value>> {
    let object = value.as_object()?;
    match object.get("error") {
        Some(Value::Object(error)) => Some(error),
        _ => (object.get("object") == Some(&json!("error"))).then_some(object),
    }
}

/// The ProviderError of an error object; `retryable` overrides the derived value.
fn from_envelope(
    status: u16,
    envelope: &Map<String, Value>,
    retryable: Option<bool>,
) -> ProviderError {
    let message = text(envelope.get("message")).unwrap_or_else(|| format!("HTTP {status}"));
    let mut error = ProviderError::new(code_of(status, envelope), status, message);
    error.provider_code = text(envelope.get("code")).or_else(|| text(envelope.get("type")));
    error.retryable = retryable.unwrap_or(error.retryable);
    error
}

/// Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
/// code }`, coded by `code_of`. The provider code is its string `code`, else its `type`. `None`
/// otherwise.
pub(crate) fn error_from_envelope(status: u16, value: &Value) -> Option<ProviderError> {
    envelope_of(value).map(|envelope| from_envelope(status, envelope, None))
}

/// The ProviderError for a non-2xx response with this body text; a body with no envelope is coded
/// by its status alone. `retryable` overrides the derived value (`x-should-retry: false`).
pub(crate) fn error_from_response(
    status: u16,
    body: &str,
    retryable: Option<bool>,
) -> ProviderError {
    let value: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    from_envelope(status, envelope_of(&value).unwrap_or(&Map::new()), retryable)
}
