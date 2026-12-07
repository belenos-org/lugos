// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Context control for lugos agents (ADR 0016, sections 7 to 9; ADR 0021, section 4).
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::redact::{Redact, RedactWhere, redact_messages};
pub use runtime::compaction::{
    CompactionMemo, CompactionOptions, OnUsage, Summarize, Summary, Trigger, TriggerView,
    compaction,
};
pub use runtime::redaction::redaction;
pub use runtime::tool_selection::{Select, ToolSelectionOptions, tool_selection};
