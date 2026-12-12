// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The routes of lugos agents as axum routes (ADR 0029, section 5): axum matches the path and the
//! method and reads the body; every answer is that of `agui_router`.

use super::exchange::exchange;
use axum::Router;
use axum::routing::{get, post};
use lugos_ag_ui::{AguiRouterOptions, agui_router};
use lugos_core::LugosError;

/// The agents, their approvals and the queue as an axum router, to `nest` under a prefix or to
/// `merge`.
///
/// It has `POST /agents/{name}/runs` and, with `approvals`, `GET /approvals`, which answer as
/// [`agui_router`] does with the same options; their work runs in the options' `spawn`. The agent's
/// name is read from the path as the client sent it, still encoded. The layers the application puts
/// around the router run before any hook. The URL a hook receives has no prefix.
///
/// axum answers by itself: 404 for another path, 405 for another method, and 413, with nothing run,
/// for a body above its `DefaultBodyLimit` (2 MB unless the application changes it).
///
/// An application with a state of type `S` nests `lugos_router(options)?.with_state(())`.
///
/// # Errors
///
/// A `config_invalid` error as [`agui_router`] gives it, or for a `prefix` in the options: nesting
/// gives one.
pub fn lugos_router<C: Send + Sync + 'static>(
    options: AguiRouterOptions<C>,
) -> Result<Router, LugosError> {
    if !options.prefix.is_empty() {
        let message = "lugos: prefix must be empty under axum; nest the router under it.";
        return Err(LugosError::config(message));
    }
    let queue = options.approvals.is_some();
    let serve = agui_router(options)?;
    let mut router = Router::new().route("/agents/{name}/runs", post(exchange));
    if queue {
        router = router.route("/approvals", get(exchange));
    }
    Ok(router.with_state(serve))
}
