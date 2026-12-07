// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Compaction (ADR 0016, section 7): once the caller's trigger holds, the head of the planned
//! messages, cut by whole chunks of steps, is replaced by the caller's summary in a user message.
//! The summary is memoised by the head, so the request prefix stays stable between two cuts.

use crate::domain::cut::cut;
use crate::domain::json::text;
use crate::runtime::hash::sha256;
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    BoxError, LugosError, Message, Middleware, PreparedRequest, ReportedUsage, StepContext, Usage,
    UserPart,
};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

/// The caller's store of summaries, by key. A `Mutex<HashMap<String, String>>` fits; its lifetime
/// and scope are the caller's. A failing `get` or `set` fails the run.
pub trait CompactionMemo: Send + Sync {
    /// The summary stored under `key`, if any.
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>>;
    /// Stores `text` under `key`.
    fn set<'a>(&'a self, key: &'a str, text: &'a str) -> BoxFuture<'a, Result<(), BoxError>>;
}

impl CompactionMemo for Mutex<HashMap<String, String>> {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        let map = self.lock().unwrap_or_else(PoisonError::into_inner);
        futures::future::ready(Ok(map.get(key).cloned())).boxed()
    }

    fn set<'a>(&'a self, key: &'a str, text: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        let mut map = self.lock().unwrap_or_else(PoisonError::into_inner);
        map.insert(key.to_owned(), text.to_owned());
        futures::future::ready(Ok(())).boxed()
    }
}

/// What the trigger sees: the planned messages, their size with the tools as JSON bytes (an
/// upper bound on tokens) and the run's usage so far.
#[derive(Debug)]
#[non_exhaustive]
pub struct TriggerView<'a> {
    /// The planned messages.
    pub messages: &'a [Message],
    /// The UTF-8 length of the request's JSON text.
    pub request_bytes: u64,
    /// The run's usage so far.
    pub usage: Usage,
}

/// Whether to compact this model request.
pub type Trigger = Arc<dyn Fn(&TriggerView<'_>) -> bool + Send + Sync>;

/// A summary of the head, and the usage of the model call that wrote it, if any.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub struct Summary {
    /// The summary's text, sent as a user message.
    pub text: String,
    /// The summarizer's usage, which goes to `on_usage`, never to the run's budget.
    pub usage: Option<ReportedUsage>,
}

impl Summary {
    /// A summary without usage.
    pub fn new(text: impl Into<String>) -> Self {
        Self { text: text.into(), usage: None }
    }
}

/// Writes the summary of the head, given the hook context of that step.
pub type Summarize<C> = Arc<
    dyn Fn(Vec<Message>, StepContext<C>) -> BoxFuture<'static, Result<Summary, BoxError>>
        + Send
        + Sync,
>;

/// Receives the summarizer's usage with the hook context of that step.
pub type OnUsage<C> = Arc<dyn Fn(ReportedUsage, &StepContext<C>) + Send + Sync>;

/// The options of [`compaction`]. The last `keep_steps` steps are kept verbatim and the cut moves
/// by `chunk_steps` steps, both at least 1. `namespace` tells apart two compactions that share
/// one `memo`. The memo key holds neither the run nor its context: a summarizer whose behaviour
/// depends on them needs one memo, or one `namespace`, per tenant.
#[non_exhaustive]
pub struct CompactionOptions<C = ()> {
    /// Whether to compact a model request.
    pub trigger: Trigger,
    /// The caller's summarizer.
    pub summarize: Summarize<C>,
    /// The steps kept verbatim, at least 1.
    pub keep_steps: u64,
    /// The steps the cut moves by, at least 1.
    pub chunk_steps: u64,
    /// The caller's store of summaries.
    pub memo: Arc<dyn CompactionMemo>,
    /// Tells apart two compactions sharing one memo.
    pub namespace: Option<String>,
    /// Receives the summarizer's usage.
    pub on_usage: Option<OnUsage<C>>,
}

impl<C> CompactionOptions<C> {
    /// The options with no namespace and no `on_usage`.
    pub fn new<T, S>(
        trigger: T,
        summarize: S,
        keep_steps: u64,
        chunk_steps: u64,
        memo: Arc<dyn CompactionMemo>,
    ) -> Self
    where
        T: Fn(&TriggerView<'_>) -> bool + Send + Sync + 'static,
        S: Fn(Vec<Message>, StepContext<C>) -> BoxFuture<'static, Result<Summary, BoxError>>
            + Send
            + Sync
            + 'static,
    {
        let (trigger, summarize) = (Arc::new(trigger), Arc::new(summarize));
        Self { trigger, summarize, keep_steps, chunk_steps, memo, namespace: None, on_usage: None }
    }
}

/// A middleware whose `prepare_model` replaces the head of long transcripts with a summary.
///
/// # Errors
///
/// `config_invalid` when `keep_steps` or `chunk_steps` is 0.
pub fn compaction<C: Send + Sync + 'static>(
    options: CompactionOptions<C>,
) -> Result<Middleware<C>, LugosError> {
    if options.keep_steps == 0 || options.chunk_steps == 0 {
        return Err(LugosError::config(
            "compaction: keepSteps and chunkSteps must be integers ≥ 1",
        ));
    }
    let options = Arc::new(options);
    let mut middleware = Middleware::default();
    middleware.prepare_model =
        Some(Arc::new(move |ctx, request| prepare(Arc::clone(&options), ctx, request).boxed()));
    Ok(middleware)
}

/// The request with its head replaced by the summary, once the trigger holds and the cut holds
/// a step.
async fn prepare<C: Send + Sync + 'static>(
    options: Arc<CompactionOptions<C>>,
    ctx: StepContext<C>,
    mut request: PreparedRequest,
) -> Result<PreparedRequest, BoxError> {
    let request_bytes = text(&request).len() as u64;
    let view = TriggerView { messages: &request.messages, request_bytes, usage: ctx.usage };
    let parts = if (options.trigger)(&view) {
        cut(&request.messages, options.keep_steps, options.chunk_steps)
    } else {
        None
    };
    let Some(parts) = parts else { return Ok(request) };
    let key = sha256(&text(&(&options.namespace, &parts.head)));
    let summary = match options.memo.get(&key).await? {
        Some(summary) => summary,
        None => {
            let mut copy = StepContext::new(
                ctx.run_id.clone(),
                ctx.step,
                ctx.messages.clone(),
                ctx.usage,
                Arc::clone(&ctx.context),
            );
            copy.signal = ctx.signal.clone();
            let summary = (options.summarize)(parts.head, copy).await?;
            options.memo.set(&key, &summary.text).await?;
            if let (Some(usage), Some(on_usage)) = (summary.usage, &options.on_usage) {
                on_usage(usage, &ctx);
            }
            summary.text
        }
    };
    let mut messages = parts.system;
    messages.push(Message::User { content: vec![UserPart::Text { text: summary }] });
    messages.extend(parts.tail);
    request.messages = messages.into();
    Ok(request)
}
