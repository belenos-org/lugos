// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Human-in-the-loop for lugos runs.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::elicitation::{check_elicitation, parse_elicitation};
pub use domain::requests::{AnswerInput, AnswerOutcome, RecordOptions};
pub use domain::task_status::{
    A2aTaskState, FinishedStopReason, McpTaskStatus, RunStatus, a2a_task_state, mcp_task_status,
    run_status,
};
pub use runtime::approvals::{
    ApprovalDesk, DeskOptions, DurableRuns, ResumeReadiness, create_approvals,
};
pub use runtime::ask_tool::{AskToolOptions, ask_tool};
pub use runtime::managed::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, AskSlot, Deleted, LabelsShape, LifecycleShape,
    ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape, Page, PruneQueryShape,
    RunClaimOf, RunRecordOf, RunWriteOf, ScopeShape, StateSlot, StoredRunOf, SummaryShape,
};
pub use runtime::memory_run_store::{MemoryRunStore, managed_memory_run_store, memory_run_store};
pub use runtime::memory_store::{
    ApprovalRecordEntry, MemoryApprovalStore, MemoryApprovalStoreJson, StoredRunEntry,
    managed_memory_approval_store, memory_approval_store,
};
