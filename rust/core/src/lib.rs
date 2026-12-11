// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The lugos core: agents, runs, events and ports, written against `futures` with no async
//! runtime (ADR 0018, section 7).
//!
//! Every type that crosses a boundary has the reference's JSON form through serde: events, messages,
//! stream parts, tool calls and results, usage, approval requests and records, run states, run
//! records and their journals. A field the reference may write as `null` or leave out is an
//! `Option<Value>` that reads a present `null` as `Some(Value::Null)` and an absent field as `None`;
//! reading a value that is not one of those forms is an `Err`. Fallible functions return
//! [`LugosError`], whose [`ErrorCode`] is stable.
//!
//! Every decision on run state and event order is taken by a pure state machine; the runtime
//! drives it through the ports: a run is a [`RunHandle`], a `Stream` of [`AgentEvent`] with an
//! awaitable result, which any executor can poll. Tool calls run concurrently, at most
//! `max_parallel_tools` at a time. An abort ends the run at once; lugos never cancels a running
//! tool, and the tool calls still running are handed over by [`RunHandle::residual`].
//!
//! # Evolution
//!
//! Enums that will grow are `#[non_exhaustive]`, so a `match` outside this crate keeps a wildcard
//! arm:
//!
//! ```
//! use lugos_core::AgentEvent;
//!
//! fn label(event: &AgentEvent) -> &'static str {
//!     match event {
//!         AgentEvent::RunStarted { .. } => "started",
//!         AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. } => "ended",
//!         _ => "running",
//!     }
//! }
//! # assert_eq!(label(&AgentEvent::StepStarted { step: 1 }), "running");
//! ```
//!
//! An exhaustive `match` on [`AgentEvent`], naming every variant of today, does not compile:
//!
//! ```compile_fail,E0004
//! use lugos_core::AgentEvent;
//!
//! fn label(event: &AgentEvent) -> &'static str {
//!     match event {
//!         AgentEvent::RunStarted { .. } => "run.started",
//!         AgentEvent::StepStarted { .. } => "step.started",
//!         AgentEvent::TextDelta { .. } => "text.delta",
//!         AgentEvent::ObjectDelta { .. } => "object.delta",
//!         AgentEvent::ToolCall { .. } => "tool.call",
//!         AgentEvent::ToolResult { .. } => "tool.result",
//!         AgentEvent::Decision { .. } => "decision",
//!         AgentEvent::Interrupt { .. } => "interrupt",
//!         AgentEvent::Usage { .. } => "usage",
//!         AgentEvent::RunFinished { .. } => "run.finished",
//!         AgentEvent::RunError { .. } => "run.error",
//!     }
//! }
//! ```
//!
//! Option structs are `#[non_exhaustive]` and implement `Default`: start from `default()` and
//! assign fields.
//!
//! ```
//! let mut options = lugos_core::AgentOptions::<()>::default();
//! options.name = "support".to_owned();
//! # assert_eq!(options.name, "support");
//! ```
//!
//! A struct literal of an options struct does not compile outside this crate:
//!
//! ```compile_fail,E0639
//! let options = lugos_core::AgentOptions {
//!     name: "support".to_owned(),
//!     instructions: None,
//!     ids: None,
//! };
//! ```
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod ports;
mod runtime;

pub use domain::budget::{Budget, MEDIA_TOKENS};
pub use domain::decision::{
    ApprovalAnswer, ApprovalRequest, Approvals, Decision, DenialAction, Elicitation, HookName,
    OutcomeUnknown,
};
pub use domain::errors::{ErrorCode, LugosError, SerializableError};
pub use domain::events::{AgentEvent, StopReason};
pub use domain::filter::{Filter, FilterClause, matches_filter};
pub use domain::journal::{JournalEntry, RunEnd, Save, SettledOutcome, ToolOutcome};
pub use domain::json::{JsonSchema, json_text};
pub use domain::messages::{
    AssistantPart, FilePart, History, ImagePart, Message, ProviderData, RunInput, ToolPart,
    UserPart,
};
pub use domain::model_call::{
    FinishReason, ModelRequest, ModelStreamPart, NamedTool, PreparedRequest, ResponseFormat,
    ToolChoice, ToolSpec, UnifiedFinishReason, request_byte_length, request_byte_length_with,
};
pub use domain::run_result::RunResult;
pub use domain::run_state::StreamText;
pub use domain::run_state::{
    CheckpointPoint, ConversationExchange, EndOutput, RunConversation, Saved, SerializedRunState,
};
pub use domain::tool_call::{
    Effect, ToolCall, ToolElicitation, ToolError, ToolErrorCode, ToolResult, ToolResultKind,
};
pub use domain::usage::{PartialUsage, ReportedUsage, Usage};
pub use ports::BoxError;
pub use ports::approval_store::{
    ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalUpdate, ApprovalWrite,
    ElicitationAction, RunClaim, StoredRun,
};
pub use ports::clock::Clock;
pub use ports::conversation_store::ConversationStore;
pub use ports::embedding::{EmbeddingPort, EmbeddingRequest, EmbeddingResponse};
pub use ports::http::{HttpBody, HttpRequest, HttpResponse, HttpTransport};
pub use ports::ids::IdGen;
pub use ports::middleware::{
    AfterModel, AfterTool, BeforeModel, BeforeTool, Decided, Middleware, PrepareModel, StepContext,
};
pub use ports::model::ModelPort;
pub use ports::run_store::{
    Acquired, Created, Lease, RecordLease, RunRecord, RunStatus, RunStore, RunWrite, SavePort,
    Written,
};
pub use ports::signal::{AbortController, AbortSignal};
pub use ports::tool::{Tool, ToolContext, ToolOutput, is_tool_content, tool_content};
pub use ports::transcription::{
    TranscriptionPort, TranscriptionRequest, TranscriptionResponse, TranscriptionSegment,
};
pub use ports::vector::{VectorDocument, VectorHit, VectorPort, VectorQuery, VectorRecord};
pub use runtime::agent::{
    Agent, AgentOptions, Conversation, OutputCheck, OutputSchema, RunOptions, define_agent,
};
pub use runtime::ids::RandomIds;
pub use runtime::run_handle::RunHandle;

/// The pure state machine of a run, which the runtime drives: not part of the public API, and
/// free to change in any release. It is reachable for the tests shared with the reference
/// implementation (`transition.test.ts`, `prepare-model.test.ts`) and their property cases.
#[doc(hidden)]
pub mod machine {
    pub use crate::domain::run_state::{
        EndValue, Reply, RunState, Setup, Status, StreamText, initial_run_state, restore_run_state,
        serialize_run_state,
    };
    pub use crate::domain::transition::{
        Command, Consult, Consulted, LoopInput, Recovering, RunnableToolCall, Start, Transition,
        transition,
    };
}
