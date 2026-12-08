// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A port that replays stored complete replies. No timer and no executor: the write of a
//! complete reply is queued, and runs when the caller drives [`CachedModel::flush`] (divergence
//! D-34), so a slow or failing cache never delays a run.

use super::hash::default_key;
use super::report::{ErrorFn, Queue, report};
use crate::domain::complete_reply::is_complete_reply;
use crate::domain::errors::CacheEntryInvalid;
use futures::future::{BoxFuture, FutureExt};
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage};
use std::sync::Arc;

/// The caller's store of complete replies, by key. lugos ships no store and no lifetime.
pub trait ModelCache: Send + Sync {
    /// The reply stored under `key`, if any.
    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>>;

    /// Stores `parts` under `key`.
    fn set<'a>(
        &'a self,
        key: &'a str,
        parts: &'a [ModelStreamPart],
    ) -> BoxFuture<'a, Result<(), BoxError>>;
}

/// The key of a model call.
pub type KeyFn = Arc<dyn Fn(&ModelRequest) -> String + Send + Sync>;

/// The options of [`cached_model`]: start from `default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct CachedModelOptions {
    /// The key of a model call. Default: the lowercase hex SHA-256 of `[port.id, request]` as
    /// JSON text, an object's keys sorted (divergence D-37).
    pub key: Option<KeyFn>,
    /// Receives each cache failure: a failed `get` or `set`, or an invalid stored entry.
    pub on_error: Option<ErrorFn>,
}

struct Shared {
    port: Arc<dyn ModelPort>,
    cache: Arc<dyn ModelCache>,
    options: CachedModelOptions,
    writes: Arc<Queue>,
}

impl Shared {
    /// Queues the write of a complete reply; the write holds no reference to this model.
    fn store(&self, key: String, parts: Vec<ModelStreamPart>) {
        let (cache, on_error) = (Arc::clone(&self.cache), self.options.on_error.clone());
        let write = async move {
            if let Err(error) = cache.set(&key, &parts).await {
                report(on_error.as_ref(), error.as_ref());
            }
        };
        self.writes.push(write.boxed());
    }

    /// The stored reply under `key`, if it is complete; a failure or an invalid entry is a miss
    /// reported to `on_error`.
    async fn stored(&self, key: &str) -> Option<Vec<ModelStreamPart>> {
        let on_error = self.options.on_error.as_ref();
        match self.cache.get(key).await {
            Ok(Some(parts)) if is_complete_reply(&parts) => Some(parts),
            Ok(Some(_)) => {
                report(on_error, &CacheEntryInvalid { key: key.to_owned() });
                None
            }
            Ok(None) => None,
            Err(error) => {
                report(on_error, error.as_ref());
                None
            }
        }
    }
}

/// A replayed part: a `finish` with zero usage, any other part unchanged.
fn replayed(part: ModelStreamPart) -> ModelStreamPart {
    match part {
        ModelStreamPart::Finish { finish_reason, .. } => {
            let mut usage = ReportedUsage::default();
            (usage.input_tokens, usage.output_tokens) = (Some(0), Some(0));
            ModelStreamPart::Finish { finish_reason, usage: Some(usage) }
        }
        other => other,
    }
}

/// A port that replays stored replies; see [`cached_model`]. Clones share the queue of writes.
#[derive(Clone)]
pub struct CachedModel {
    shared: Arc<Shared>,
}

/// A port that replays the reply stored under a model call's key instead of calling `port`. It
/// stores only a complete reply (one `finish` with unified `stop` or `tool-calls`, as its last
/// part), queues the write when the stream ends, and replays with the `finish` usage set to zero.
/// A failing cache, or an invalid stored entry, is a miss reported to `on_error`. `id` is the
/// port's.
pub fn cached_model(
    port: Arc<dyn ModelPort>,
    cache: Arc<dyn ModelCache>,
    options: CachedModelOptions,
) -> CachedModel {
    let writes = Arc::default();
    CachedModel { shared: Arc::new(Shared { port, cache, options, writes }) }
}

impl CachedModel {
    /// Runs the queued writes; completes once none is queued. A write that never completes keeps
    /// this future pending, never a run; so does a write that awaits `flush()` itself.
    pub fn flush(&self) -> impl Future<Output = ()> + Send + use<> {
        Arc::clone(&self.shared.writes).drain()
    }
}

impl ModelPort for CachedModel {
    fn id(&self) -> &str {
        self.shared.port.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let shared = Arc::clone(&self.shared);
        let started = async move {
            let key = match &shared.options.key {
                Some(key) => key(&request),
                None => default_key(shared.port.id(), &request),
            };
            if let Some(parts) = shared.stored(&key).await {
                return stream::iter(parts.into_iter().map(replayed)).boxed();
            }
            let state = (shared.port.stream(request), Vec::new(), shared, key);
            stream::unfold(state, |(mut parts, mut seen, shared, key)| async move {
                let Some(part) = parts.next().await else {
                    if is_complete_reply(&seen) {
                        shared.store(key, seen);
                    }
                    return None;
                };
                seen.push(part.clone());
                Some((part, (parts, seen, shared, key)))
            })
            .boxed()
        };
        stream::once(started).flatten().boxed()
    }
}
