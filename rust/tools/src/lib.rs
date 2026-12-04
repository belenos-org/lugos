// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ready-made lugos tools: [`define_tool`] builds a core `Tool` from a JSON Schema and a check,
//! with an output check, a time limit and a result size cap; [`retrying`] runs an idempotent tool
//! again after a failure; [`todo_tool`] keeps a plan in the transcript; [`agent_tool`] runs a child
//! agent inside a tool call.
//!
//! lugos has no timer and no async runtime: a time limit takes the caller's `timeout_signal`, and a
//! retry policy the caller's `sleep`, both waiting on the caller's runtime.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::schema::{InputCheck, ToolInputSchema, ToolValidator};
pub use domain::truncation::TruncatedResult;
pub use runtime::agent_tool::{
    AgentToolOptions, ChildContext, ChildFactory, ChildOutput, OnEvent, agent_tool,
};
pub use runtime::define_tool::{
    Execute, NeedsApproval, TimeoutSignal, ToolDefinition, define_tool,
};
pub use runtime::retrying::{Delay, RetryPolicy, Sleep, retrying};
pub use runtime::todo_tool::{TodoOptions, TodoTool, todo_tool};
