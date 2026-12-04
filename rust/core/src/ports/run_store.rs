// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The run store's records: what it holds for one run (ADR 0008, section 1).

use crate::domain::journal::{JournalEntry, RunEnd};
use crate::domain::run_state::SerializedRunState;
use serde::{Deserialize, Serialize};

/// Where a run record stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    /// A process runs it, or did until it died.
    Running,
    /// It waits for an answer.
    Interrupted,
    /// It ended; the record never changes again.
    Ended,
}

/// The lease a record holds: who may execute the run, until when (milliseconds).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLease {
    /// The lease's owner.
    pub owner: String,
    /// When it expires.
    pub expires_at: u64,
}

/// What a run store holds for one run. JSON-safe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    /// The run's id.
    pub run_id: String,
    /// The run's latest state.
    pub state: SerializedRunState,
    /// Where the run stands.
    pub status: RunStatus,
    /// How it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
    /// The fencing token: only acquiring the lease increments it.
    pub version: u64,
    /// The lease, if one is held.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<RecordLease>,
    /// The journal of the run's write and external tool calls.
    pub journal: Vec<JournalEntry>,
}
