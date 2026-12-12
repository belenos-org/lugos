// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! lugos agents served to AG-UI 1.0 clients (ADR 0006; ADR 0029, section 4).
//!
//! [`agui_events`] maps the events of a run, and [`agui_handler`] serves an agent: a
//! [`HttpRequest`](lugos_core::HttpRequest) in, a streamed
//! [`HttpResponse`](lugos_core::HttpResponse) out. [`agui_router`] serves several, with their
//! approvals. The caller gives the function that runs the work, so no async runtime and no web
//! framework enters.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::events::{AguiEvent, AguiInterrupt, RunFinishedOutcome, TokenUsage};
pub use domain::input::{AguiMessage, AguiResumeEntry, AguiResumeStatus, AguiRunInput};
pub use domain::mapping::{RecordedInterrupts, agui_events};
pub use runtime::approvals::{
    ActorFn, AguiActor, AguiApprovals, AguiAssignContext, AguiDesk, AguiRefusal, AssignFn,
    CanAnswerFn, OnRefusalFn,
};
pub use runtime::handler::agui_handler;
pub use runtime::options::{
    ActivitiesFn, AguiActivity, AguiHandlerOptions, AguiPending, AguiPendingRequest,
    AguiRequestContext, AguiResume, AguiResumed, AguiRun, AguiStart, AguiStartContext, AguiStarted,
    AguiUnrecorded, InterruptsFn, ReleaseFn, ResumeFn, RunnableAgent, Serve, SpawnFn, StartFn,
};
pub use runtime::router::{AguiRouterOptions, agui_router};
