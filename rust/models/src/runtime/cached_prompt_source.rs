// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A prompt source that caches what its source resolves. No timer and no executor: a stale
//! entry is returned at once and its revalidation queued, which runs when the caller drives
//! [`CachedPromptSource::refresh`] (divergence D-35).

use super::prompt_source::{Prompt, PromptRef, PromptSource};
use super::report::{ErrorFn, Queue, lock, report};
use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use lugos_core::{BoxError, Clock, ErrorCode, LugosError};
use serde_json::json;
use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::sync::{Arc, Mutex, Weak};

/// A caller-bundled prompt for a miss whose source call fails.
pub type PromptFallbackFn = Arc<dyn Fn(&PromptRef) -> Prompt + Send + Sync>;

/// The options of [`cached_prompt_source`]: start from [`CachedPromptSourceOptions::new`] and
/// assign fields.
#[derive(Clone)]
#[non_exhaustive]
pub struct CachedPromptSourceOptions {
    /// How long a prompt fetched by label or bare name stays fresh, in ms; a version never
    /// expires.
    pub max_age_ms: u64,
    /// Measures the age of entries; lugos reads no clock of its own.
    pub clock: Arc<dyn Clock>,
    /// A caller-bundled prompt for a miss whose source call fails, returned unmodified and never
    /// cached. Not used for `prompt_not_found` or `config_invalid`.
    pub fallback: Option<PromptFallbackFn>,
    /// Receives each source failure that no caller sees: a failed revalidation, or a miss
    /// answered by `fallback`.
    pub on_error: Option<ErrorFn>,
}

impl CachedPromptSourceOptions {
    /// Options with `max_age_ms` and `clock`, no fallback and no `on_error`.
    #[must_use]
    pub fn new(max_age_ms: u64, clock: Arc<dyn Clock>) -> Self {
        Self { max_age_ms, clock, fallback: None, on_error: None }
    }
}

/// One source call, shared by the fetches of one reference; its error is shared too.
type Flight = Shared<BoxFuture<'static, Result<Prompt, Arc<BoxError>>>>;

/// A shared source failure, handed to a second caller of the same source call.
#[derive(Debug)]
struct Relayed(Arc<BoxError>);

impl fmt::Display for Relayed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(formatter)
    }
}

impl Error for Relayed {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(self.0.as_ref().as_ref())
    }
}

/// The error itself when no one else holds it, else a [`Relayed`] copy of its text and source.
fn unshared(error: Arc<BoxError>) -> BoxError {
    Arc::try_unwrap(error).unwrap_or_else(|shared| Box::new(Relayed(shared)))
}

/// Whether the source answered: `prompt_not_found` or `config_invalid`, read from the error's
/// code or, for an error of another crate, its text.
fn answered(error: &BoxError) -> bool {
    match error.downcast_ref::<LugosError>() {
        Some(error) => error.code == ErrorCode::ConfigInvalid,
        None => error.to_string().starts_with("prompt_not_found: "),
    }
}

struct Inner {
    source: Arc<dyn PromptSource>,
    options: CachedPromptSourceOptions,
    entries: Mutex<HashMap<String, (Prompt, u64)>>,
    flights: Mutex<HashMap<String, Flight>>,
    revalidations: Arc<Queue>,
}

impl Inner {
    /// The running source call of `key`, or a new one, which caches its prompt when it settles.
    /// It holds this cache weakly, so a call never driven to its end keeps nothing alive.
    fn fetch(self: &Arc<Self>, key: &str, reference: &PromptRef) -> Flight {
        let mut flights = lock(&self.flights);
        if let Some(flight) = flights.get(key) {
            return flight.clone();
        }
        let (source, reference) = (Arc::clone(&self.source), reference.clone());
        let (cache, key_owned) = (Arc::downgrade(self), key.to_owned());
        let flight = async move {
            let fetched = source.get(&reference).await;
            if let Some(inner) = Weak::upgrade(&cache) {
                if let Ok(prompt) = &fetched {
                    let at = inner.options.clock.now();
                    lock(&inner.entries).insert(key_owned.clone(), (prompt.clone(), at));
                }
                lock(&inner.flights).remove(&key_owned);
            }
            fetched.map_err(Arc::new)
        };
        let flight = flight.boxed().shared();
        flights.insert(key.to_owned(), flight.clone());
        flight
    }
}

/// A prompt source that caches by reference; see [`cached_prompt_source`]. Clones share the
/// cache.
#[derive(Clone)]
pub struct CachedPromptSource {
    inner: Arc<Inner>,
}

/// A prompt source that caches what `source` resolves, by reference: a version forever, a label
/// or a bare name for `max_age_ms`, then served stale while one queued revalidation waits for
/// [`CachedPromptSource::refresh`]. Concurrent misses of one reference share one source call
/// (a `futures` `Shared` future), which keeps running while any caller awaits it. Failures are
/// never cached, and the cache grows by one entry per distinct reference.
#[must_use]
pub fn cached_prompt_source(
    source: Arc<dyn PromptSource>,
    options: CachedPromptSourceOptions,
) -> CachedPromptSource {
    let (entries, flights, revalidations) = (Mutex::default(), Mutex::default(), Arc::default());
    CachedPromptSource {
        inner: Arc::new(Inner { source, options, entries, flights, revalidations }),
    }
}

impl CachedPromptSource {
    /// Runs the queued revalidations; completes once none is queued. A revalidation that awaits
    /// `refresh()` itself never completes, and keeps this future pending.
    pub fn refresh(&self) -> impl Future<Output = ()> + Send + use<> {
        Arc::clone(&self.inner.revalidations).drain()
    }
}

impl PromptSource for CachedPromptSource {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        let inner = &self.inner;
        async move {
            if reference.version.is_some() && reference.label.is_some() {
                let message =
                    "cachedPromptSource: a reference names a version or a label, not both";
                return Err(LugosError::config(message).into());
            }
            let key = json!([reference.name, reference.version, reference.label]).to_string();
            let entry = lock(&inner.entries).get(&key).cloned();
            let options = &inner.options;
            if let Some((prompt, at)) = entry {
                let stale = reference.version.is_none()
                    && options.clock.now().saturating_sub(at) >= options.max_age_ms;
                if stale && !lock(&inner.flights).contains_key(&key) {
                    let on_error = options.on_error.clone();
                    let revalidation = inner.fetch(&key, reference).map(move |fetched| {
                        if let Err(error) = fetched {
                            report(on_error.as_ref(), error.as_ref().as_ref());
                        }
                    });
                    inner.revalidations.push(revalidation.boxed());
                }
                return Ok(prompt);
            }
            let error = match inner.fetch(&key, reference).await {
                Ok(prompt) => return Ok(prompt),
                Err(error) => unshared(error),
            };
            match &options.fallback {
                Some(fallback) if !answered(&error) => {
                    report(options.on_error.as_ref(), error.as_ref());
                    Ok(fallback(reference))
                }
                _ => Err(error),
            }
        }
        .boxed()
    }
}
