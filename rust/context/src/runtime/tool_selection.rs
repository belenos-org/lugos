// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Tool selection (ADR 0016, section 8): the caller's `select` names the tools a step offers;
//! the agent's order is kept, so that the tool list changes as little as possible.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, Middleware, StepContext, ToolSpec};
use std::collections::HashSet;
use std::sync::Arc;

/// Names the tools to offer at a step, given its hook context and the planned tools.
pub type Select<C> = Arc<
    dyn Fn(&StepContext<C>, &[ToolSpec]) -> BoxFuture<'static, Result<Vec<String>, BoxError>>
        + Send
        + Sync,
>;

/// The options of [`tool_selection`]. `select` returns the names of the tools to offer at this
/// step; names not in the request are ignored. `always` names tools offered at every step.
/// `end_on` names the agent's end tool, which is always offered: give it the agent's own
/// `end_on`, which the hook cannot see. A tool chosen by the agent's `tool_choice` goes in
/// `always`.
#[non_exhaustive]
pub struct ToolSelectionOptions<C = ()> {
    /// The caller's selection.
    pub select: Select<C>,
    /// Tools offered at every step.
    pub always: Vec<String>,
    /// The agent's end tool.
    pub end_on: Option<String>,
}

impl<C> ToolSelectionOptions<C> {
    /// The options with no `always` and no `end_on`.
    pub fn new<S>(select: S) -> Self
    where
        S: Fn(&StepContext<C>, &[ToolSpec]) -> BoxFuture<'static, Result<Vec<String>, BoxError>>
            + Send
            + Sync
            + 'static,
    {
        Self { select: Arc::new(select), always: Vec::new(), end_on: None }
    }
}

/// A middleware whose `prepare_model` hides the tools `select` does not name at each step.
#[must_use]
pub fn tool_selection<C: Send + Sync + 'static>(options: ToolSelectionOptions<C>) -> Middleware<C> {
    let ToolSelectionOptions { select, mut always, end_on } = options;
    always.extend(end_on);
    let always = Arc::new(always);
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(move |ctx, mut request| {
        let (selected, always) = (select(&ctx, &request.tools), Arc::clone(&always));
        async move {
            let mut offered: HashSet<String> = selected.await?.into_iter().collect();
            offered.extend(always.iter().cloned());
            request.tools.retain(|spec| offered.contains(&spec.name));
            Ok(request)
        }
        .boxed()
    }));
    middleware
}
