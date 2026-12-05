// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The grounding guard (ADR 0006, section 8): a reply that cites a passage not retrieved in this
//! run is discarded with guidance, including its tool calls, and the model tries again.

use crate::domain::grounding::{grounding_feedback, retrieved_ids, ungrounded};
use futures::FutureExt;
use futures::future;
use lugos_core::{Decision, Message, Middleware, StepContext};
use std::sync::Arc;

/// Which passage ids a reply cites.
pub type CitedFn = Arc<dyn Fn(&Message) -> Vec<String> + Send + Sync>;
/// The guidance sent to the model, from the distinct ungrounded ids in citation order.
pub type FeedbackFn = Arc<dyn Fn(&[String]) -> String + Send + Sync>;

/// The options of the grounding guard: start from [`GroundedCitationsOptions::new`] and assign
/// fields.
#[non_exhaustive]
pub struct GroundedCitationsOptions {
    /// The passage ids a reply cites: the application decides where its citations live.
    pub cited: CitedFn,
    /// The name of the retrieval tool whose results ground citations; `search` by default.
    pub tool: String,
    /// The guidance sent to the model, from the distinct ungrounded ids in citation order; a
    /// default text naming them when `None`.
    pub feedback: Option<FeedbackFn>,
}

impl GroundedCitationsOptions {
    /// The options of a guard reading citations with `cited`, over the tool `search`.
    pub fn new(cited: impl Fn(&Message) -> Vec<String> + Send + Sync + 'static) -> Self {
        Self { cited: Arc::new(cited), tool: "search".to_owned(), feedback: None }
    }
}

/// A middleware whose `after_model` hook guides the model when the reply cites a passage id that
/// no earlier result of the retrieval tool in this run returned. A citation in the same reply as
/// its search is not grounded yet, and a truncated result retrieves nothing. It checks grounding
/// only: which reply means abstaining is the application's rule.
#[must_use]
pub fn grounded_citations<C: Send + Sync + 'static>(
    options: GroundedCitationsOptions,
) -> Middleware<C> {
    let GroundedCitationsOptions { cited, tool, feedback } = options;
    let mut middleware = Middleware::default();
    middleware.after_model = Some(Arc::new(move |ctx: StepContext<C>, reply: Message| {
        let ids = ungrounded(cited(&reply), &retrieved_ids(&ctx.messages, &tool));
        let decision = if ids.is_empty() {
            Decision::Proceed
        } else {
            let feedback =
                feedback.as_ref().map_or_else(|| grounding_feedback(&ids, &tool), |f| f(&ids));
            Decision::Guide { feedback }
        };
        future::ready(Ok(decision)).boxed()
    }));
    middleware
}
