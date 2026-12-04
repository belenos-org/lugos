// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Credentials (ADR 0005) and the caller's body fields (ADR 0012, section 4): resolved at every
//! attempt, merged in order (headers case-insensitively).

use crate::mapping::errors::{ProviderError, ProviderErrorCode};
use crate::mapping::request::JsonObject;
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, LugosError, SerializableError};
use serde_json::Value;
use std::future::Future;
use std::sync::Arc;

/// A value the caller supplies on demand, at every attempt. Dropping the model call drops the
/// future (divergence D-3: there is no abort signal to pass).
pub type Resolvable<T> = Arc<dyn Fn() -> BoxFuture<'static, Result<T, BoxError>> + Send + Sync>;

/// A [`Resolvable`] from an async function.
pub fn resolvable<T, F, Fut>(resolve: F) -> Resolvable<T>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<T, BoxError>> + Send + 'static,
{
    Arc::new(move || resolve().boxed())
}

/// A value given once, or resolved at every attempt.
#[derive(Clone)]
pub enum Supplied<T> {
    /// The same value at every attempt.
    Value(T),
    /// A value resolved at every attempt.
    Resolve(Resolvable<T>),
}

impl<T: std::fmt::Debug> std::fmt::Debug for Supplied<T> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Value(value) => formatter.debug_tuple("Value").field(value).finish(),
            Self::Resolve(_) => formatter.write_str("Resolve(..)"),
        }
    }
}

/// Headers sent with every request: names and values, in order.
pub type HeadersOption = Supplied<Vec<(String, String)>>;

/// Fields added to the body of a model call.
pub type BodyOption = Supplied<JsonObject>;

/// One source of credentials: the provider's own, or a model's overrides. Start from
/// `CredentialOptions::default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct CredentialOptions {
    /// Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt.
    pub api_key: Option<Resolvable<String>>,
    /// Headers sent with every request, applied after `api_key`.
    pub headers: Option<HeadersOption>,
}

/// The options of a model: credentials, and fields added to the body of its model calls. Start
/// from `ModelOptions::default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct ModelOptions {
    /// Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt.
    pub api_key: Option<Resolvable<String>>,
    /// Headers sent with every request, applied after `api_key`.
    pub headers: Option<HeadersOption>,
    /// Fields added to the body of every model call (chat, Open Responses, Messages), for example
    /// `safety_identifier`, `metadata` or `include`; applied after the provider's, shallowly. A
    /// field the model sets is reserved and refused.
    pub body: Option<BodyOption>,
}

/// The error of credentials or body fields that could not be resolved.
fn unavailable(cause: Option<BoxError>) -> ProviderError {
    let message = "The credentials could not be resolved: apiKey, headers or body failed";
    let mut error = ProviderError::new(ProviderErrorCode::CredentialsUnavailable, 0, message);
    error.source = cause;
    error
}

/// A failure before any request is sent: credentials, or a reserved body field.
#[derive(Debug)]
pub(crate) enum Refused {
    /// A provider error: credentials, or the last attempt.
    Provider(ProviderError),
    /// A body field the model sets.
    Config(LugosError),
}

impl Refused {
    /// The JSON form a stream's `error` part carries.
    pub(crate) fn to_value(&self) -> Value {
        match self {
            Self::Provider(error) => error.to_value(),
            Self::Config(error) => {
                serde_json::to_value(SerializableError::from(error)).unwrap_or(Value::Null)
            }
        }
    }

    /// The error `embed` and `transcribe` return.
    pub(crate) fn boxed(self) -> BoxError {
        match self {
            Self::Provider(error) => Box::new(error),
            Self::Config(error) => Box::new(error),
        }
    }
}

fn reserved_error(field: &str) -> LugosError {
    LugosError::config(format!("httpProvider: body must not set {field}, which the model sets"))
}

/// The first reserved field `values` sets: a top-level name, or `name.sub` for a nested one. A
/// field holding a nested reservation must be an object: any other value names that reservation.
fn reserved_in(values: &JsonObject, reserved: &[&str]) -> Option<String> {
    values.iter().find_map(|(key, value)| {
        if reserved.contains(&key.as_str()) {
            return Some(key.clone());
        }
        let nested =
            reserved.iter().filter_map(|path| path.strip_prefix(key.as_str())?.strip_prefix('.'));
        let mut hits =
            nested.filter(|sub| value.as_object().is_none_or(|object| object.contains_key(*sub)));
        hits.next().map(|sub| format!("{key}.{sub}"))
    })
}

/// Checks a body option when its model is built: a resolver is read only at each attempt; an
/// object must not set a reserved field.
pub(crate) fn check_body(body: Option<&BodyOption>, reserved: &[&str]) -> Result<(), LugosError> {
    match body {
        Some(Supplied::Value(values)) => {
            reserved_in(values, reserved).map_or(Ok(()), |field| Err(reserved_error(&field)))
        }
        _ => Ok(()),
    }
}

/// The model's fields, then the caller's; an object both set, with a nested reservation, merged.
fn merged(fields: &JsonObject, added: JsonObject, reserved: &[&str]) -> JsonObject {
    let mut body = fields.clone();
    for (key, value) in added {
        let nested = reserved
            .iter()
            .any(|path| path.strip_prefix(key.as_str()).is_some_and(|rest| rest.starts_with('.')));
        let value = match (value, fields.get(&key)) {
            (Value::Object(mut value), Some(Value::Object(own))) if nested => {
                value.extend(own.clone());
                Value::Object(value)
            }
            (value, _) => value,
        };
        body.insert(key, value);
    }
    body
}

/// The value of a source: given, or resolved now.
async fn resolved<T: Clone>(source: &Supplied<T>) -> Result<T, BoxError> {
    match source {
        Supplied::Value(value) => Ok(value.clone()),
        Supplied::Resolve(resolve) => resolve().await,
    }
}

/// The JSON text of one attempt's body: the model's `fields`, then each source's in order. A
/// failing source gives `credentials_unavailable`; a reserved field, a `config_invalid` error
/// naming it.
pub(crate) async fn body_for(
    sources: &[BodyOption],
    fields: &JsonObject,
    reserved: &[&str],
) -> Result<Vec<u8>, Refused> {
    let mut added = JsonObject::new();
    for source in sources {
        added.extend(
            resolved(source).await.map_err(|cause| Refused::Provider(unavailable(Some(cause))))?,
        );
    }
    if let Some(field) = reserved_in(&added, reserved) {
        return Err(Refused::Config(reserved_error(&field)));
    }
    serde_json::to_vec(&merged(fields, added, reserved))
        .map_err(|cause| Refused::Provider(unavailable(Some(cause.into()))))
}

/// Whether `name` and `value` make a header `fetch` would send: a token, and a value without CR,
/// LF or NUL.
fn valid(name: &str, value: &str) -> bool {
    let token = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c);
    !name.is_empty() && name.chars().all(token) && !value.contains(['\r', '\n', '\0'])
}

/// Sets the header `name` (in lower case, as `fetch` keeps names), replacing any of that name.
pub(crate) fn set_header(headers: &mut Vec<(String, String)>, name: &str, value: &str) {
    let name = name.to_ascii_lowercase();
    headers.retain(|(key, _)| *key != name);
    headers.push((name, value.to_owned()));
}

/// The headers of one attempt: each source in order, a later one winning whatever the case of
/// its names. A failing source gives a `credentials_unavailable` error whose message holds no
/// header value.
pub(crate) async fn headers_for(
    sources: &[CredentialOptions],
) -> Result<Vec<(String, String)>, ProviderError> {
    let mut headers = Vec::new();
    for source in sources {
        if let Some(api_key) = &source.api_key {
            let key = api_key().await.map_err(|cause| unavailable(Some(cause)))?;
            let bearer = format!("Bearer {key}");
            if key.is_empty() || !valid("authorization", &bearer) {
                return Err(unavailable(Some("apiKey returned no key".into())));
            }
            set_header(&mut headers, "authorization", &bearer);
        }
        if let Some(extra) = &source.headers {
            for (name, value) in resolved(extra).await.map_err(|cause| unavailable(Some(cause)))? {
                if !valid(&name, &value) {
                    return Err(unavailable(Some("a header is not valid".into())));
                }
                set_header(&mut headers, &name, &value);
            }
        }
    }
    Ok(headers)
}
