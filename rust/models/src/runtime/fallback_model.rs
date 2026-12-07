// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A port that falls back to the next port when one fails before its first part.

use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{LugosError, ModelPort, ModelRequest, ModelStreamPart};
use serde_json::Value;
use std::sync::Arc;

/// Whether a failure before the first part moves on to the next port.
pub type ShouldFallBackFn = Arc<dyn Fn(&Value) -> bool + Send + Sync>;

/// Called at each switch, with the failure and the port that failed.
pub type OnFallBackFn = Arc<dyn Fn(&Value, &dyn ModelPort) + Send + Sync>;

/// The options of [`fallback_model`]: start from `default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct FallbackOptions {
    /// Whether a failure moves on to the next port. Default: its `retryable` is `true`.
    pub should_fall_back: Option<ShouldFallBackFn>,
    /// Called at each switch.
    pub on_fall_back: Option<OnFallBackFn>,
}

/// A port that tries its ports in order; see [`fallback_model`].
#[derive(Clone)]
pub struct FallbackModel {
    ports: Arc<[Arc<dyn ModelPort>]>,
    options: FallbackOptions,
}

/// A port that tries `ports` in order. It moves to the next port only before the first part:
/// when the current one yields an `error` part first (a Rust model stream's failure) and
/// `should_fall_back` accepts its error. After any other first part, the stream passes through
/// unchanged; the last port's failure surfaces in its own form. `id` is the first port's.
///
/// # Errors
///
/// `config_invalid` when `ports` is empty.
pub fn fallback_model(
    ports: Vec<Arc<dyn ModelPort>>,
    options: FallbackOptions,
) -> Result<FallbackModel, LugosError> {
    if ports.is_empty() {
        return Err(LugosError::config("fallbackModel needs at least one port"));
    }
    Ok(FallbackModel { ports: ports.into(), options })
}

/// The caller's predicate, or the default: the error says a later attempt may succeed.
fn should_fall_back(options: &FallbackOptions, error: &Value) -> bool {
    options
        .should_fall_back
        .as_ref()
        .map_or_else(|| error.get("retryable") == Some(&Value::Bool(true)), |should| should(error))
}

impl ModelPort for FallbackModel {
    fn id(&self) -> &str {
        self.ports.first().map_or("", |port| port.id())
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let ports = Arc::clone(&self.ports);
        let options = self.options.clone();
        let attempts = async move {
            for (index, port) in ports.iter().enumerate() {
                let mut parts = port.stream(request.clone());
                let first = match parts.next().await {
                    None => return stream::empty().boxed(),
                    Some(ModelStreamPart::Error { error, .. })
                        if index + 1 < ports.len() && should_fall_back(&options, &error) =>
                    {
                        drop(parts);
                        if let Some(on_fall_back) = &options.on_fall_back {
                            on_fall_back(&error, port.as_ref());
                        }
                        continue;
                    }
                    Some(first) => first,
                };
                return stream::once(async { first }).chain(parts).boxed();
            }
            stream::empty().boxed()
        };
        stream::once(attempts).flatten().boxed()
    }
}
