// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The lugos core: agents, runs, events and ports, written against `futures` with no async
//! runtime (ADR 0018, section 7).
//!
//! This is the tracer of the Rust implementation (M15 T12b): a run of one step whose model streams
//! text and reports its usage, and the serde forms of the events it emits. The other events,
//! tools, further steps, hooks and the pure state machine come with the tasks that port them.
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod ports;
mod runtime;

pub use domain::events::{AgentEvent, StopReason};
pub use domain::messages::{Message, UserPart};
pub use domain::model_call::{FinishReason, ModelRequest, ModelStreamPart, UnifiedFinishReason};
pub use domain::run_result::RunResult;
pub use domain::usage::{ReportedUsage, Usage};
pub use ports::ids::IdGen;
pub use ports::model::ModelPort;
pub use runtime::agent::{Agent, AgentOptions, define_agent};
pub use runtime::run_handle::RunHandle;
