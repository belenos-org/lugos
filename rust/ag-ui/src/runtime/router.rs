// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The routes of lugos agents, without a web framework (ADR 0006, section 5; ADR 0029, section 4):
//! an AG-UI run route per agent through `agui_handler`, and an approval queue.

use super::approvals::{AguiActor, AguiApprovals, Hooks, recorder, refuse, resumer};
use super::handler::{agui_handler, answer, refusal};
use super::options::{
    ActivitiesFn, AguiHandlerOptions, AguiStartContext, AguiStarted, RunnableAgent, Serve, SpawnFn,
    StartFn,
};
use crate::domain::paths::{Route, encoded, route};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{BoxError, ConversationStore, HttpRequest, HttpResponse, LugosError};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// The options of [`agui_router`]: start from [`AguiRouterOptions::new`] and assign fields.
#[non_exhaustive]
pub struct AguiRouterOptions<C = ()> {
    /// The agents, by the name their route gives them. Their own names must be distinct: a run
    /// resumes only on the route of the agent whose name its stored state records.
    pub agents: BTreeMap<String, Arc<dyn RunnableAgent<C>>>,
    /// Decides whether and how a run starts, of any agent, new or resumed.
    pub start: StartFn<C>,
    /// Runs each request's work to its end, as in [`AguiHandlerOptions::spawn`].
    pub spawn: SpawnFn,
    /// Records, answers and lists the approval requests. Without it, there is no queue, a resume
    /// gets 400, and a run that interrupts ends with `interrupt_not_recorded`.
    pub approvals: Option<AguiApprovals>,
    /// Attaches activities to events.
    pub activities: Option<ActivitiesFn>,
    /// Holds the conversations of every agent.
    pub conversations: Option<Arc<dyn ConversationStore>>,
    /// The path before every route, such as `/ai`: literal text, percent-encoded as a path is.
    pub prefix: String,
}

impl<C> AguiRouterOptions<C> {
    /// The options of a router with no agent yet, and every other option absent. `spawn` runs the
    /// work it is given until it ends: `|work| { tokio::spawn(work); }` under tokio.
    pub fn new(
        start: impl Fn(AguiStartContext) -> BoxFuture<'static, Result<AguiStarted<C>, BoxError>>
        + Send
        + Sync
        + 'static,
        spawn: impl Fn(BoxFuture<'static, ()>) + Send + Sync + 'static,
    ) -> Self {
        Self {
            agents: BTreeMap::new(),
            start: Arc::new(start),
            spawn: Arc::new(spawn),
            approvals: None,
            activities: None,
            conversations: None,
            prefix: String::new(),
        }
    }
}

/// The queue of the request's actor, as JSON; a failure gives 500 with a fixed text.
async fn queue(hooks: Hooks, request: HttpRequest) -> HttpResponse {
    let listed = async {
        let actor = match (hooks.actor)(Arc::new(request)).await? {
            AguiActor::Is(actor) => actor,
            AguiActor::Respond(response) => return Ok(response),
        };
        let body = serde_json::to_vec(&hooks.desk.queue(&actor).await?)?;
        Ok(answer(200, &[("content-type", "application/json;charset=utf-8")], body))
    };
    listed.await.unwrap_or_else(|_: BoxError| refuse(500))
}

/// Serves each agent over AG-UI at `POST <prefix>/agents/<name>/runs`, and the approval queue.
///
/// A body with `resume` entries resumes a run; an unknown name gets 404 `Unknown agent.`. With
/// `approvals`, `GET <prefix>/approvals` gives the actor's pending requests as JSON. Any other path
/// or method gets 404 `Not found.`. Paths match exactly, and a name is percent-decoded once from
/// the request's URL, whose encoded slashes stay `%2F`: pass the path as it came. Every agent is
/// served as [`agui_handler`] serves one, so the answers, the claim and the run of a resume all
/// live in what `spawn` runs. The router keeps no state of its own and makes no network call.
///
/// # Errors
///
/// A `config_invalid` error for approvals that miss a hook, or for two agents of one name.
pub fn agui_router<C: Send + Sync + 'static>(
    options: AguiRouterOptions<C>,
) -> Result<Serve, LugosError> {
    let AguiRouterOptions { agents, start, spawn, approvals, activities, conversations, prefix } =
        options;
    let hooks = approvals.map(AguiApprovals::checked).transpose()?;
    let mut names = BTreeSet::new();
    let mut handlers = BTreeMap::new();
    for (route, agent) in agents {
        let name = agent.name().to_owned();
        if !names.insert(name.clone()) {
            let message =
                format!("lugos: two agents are named '{name}'; agent names must be distinct.");
            return Err(LugosError::config(message));
        }
        let handler = agui_handler(AguiHandlerOptions {
            agent,
            start: Arc::clone(&start),
            spawn: Arc::clone(&spawn),
            resume: hooks.clone().map(|hooks| resumer(name, Arc::clone(&start), hooks)),
            interrupts: hooks.clone().map(recorder),
            activities: activities.clone(),
            conversations: conversations.clone(),
        });
        handlers.insert(route, handler);
    }
    let base = encoded(&prefix);
    Ok(Arc::new(move |request, signal| {
        let refused = match (route(&base, &request.method, &request.url), &hooks) {
            (Some(Route::Run(name)), _) => match name.and_then(|name| handlers.get(&name)) {
                Some(handler) => return handler(request, signal),
                None => "Unknown agent.",
            },
            (Some(Route::Queue), Some(hooks)) => return queue(hooks.clone(), request).boxed(),
            _ => "Not found.",
        };
        future::ready(refusal(404, refused)).boxed()
    }))
}
