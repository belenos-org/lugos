// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The `SavePort` of a durable run over a `RunStore` (ADR 0008, sections 2 and 3): the created save
//! creates the record under a lease, every later save writes under it and renews it.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    BoxError, Clock, Created, JournalEntry, Lease, RecordLease, RunRecord, RunStatus, RunStore,
    RunWrite, Save, SavePort, Written,
};
use std::sync::{Arc, Mutex, PoisonError};

/// The port of a run held by `owner` at `version`: a new run's port (no run id) takes its run from
/// its created save; a resumed run's port refuses a created save. A misused port answers `Lost`.
pub(crate) struct StorePort {
    pub(crate) store: Arc<dyn RunStore>,
    pub(crate) lease_ms: u64,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) owner: String,
    pub(crate) version: u64,
    pub(crate) journal: Vec<JournalEntry>,
    pub(crate) run_id: Mutex<Option<String>>,
}

impl SavePort for StorePort {
    fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        async move {
            let expires_at = self.clock.now().saturating_add(self.lease_ms);
            let lease = Lease { owner: self.owner.clone(), version: self.version, expires_at };
            let state = match save {
                Save::Checkpoint { point: lugos_core::CheckpointPoint::Created, state } => state,
                save => {
                    let run_id = self.run_id.lock().unwrap_or_else(PoisonError::into_inner).clone();
                    let Some(run_id) = run_id else { return Ok(Written::Lost) };
                    let Some(write) = write_of(save, expires_at) else { return Ok(Written::Lost) };
                    return self.store.write(&run_id, lease, write).await;
                }
            };
            {
                let mut run_id = self.run_id.lock().unwrap_or_else(PoisonError::into_inner);
                if run_id.is_some() {
                    return Ok(Written::Lost);
                }
                *run_id = Some(state.run_id.clone());
            }
            let record = RunRecord {
                run_id: state.run_id.clone(),
                state,
                status: RunStatus::Running,
                end: None,
                version: self.version,
                lease: Some(RecordLease { owner: self.owner.clone(), expires_at }),
                journal: Vec::new(),
            };
            Ok(match self.store.create(record).await? {
                Created::Ok => Written::Ok,
                Created::Conflict => Written::Lost,
            })
        }
        .boxed()
    }
}

/// The write of a save: interrupt and end saves release the lease, the others renew it. A save
/// this port does not know writes nothing.
fn write_of(save: Save, expires_at: u64) -> Option<RunWrite> {
    let mut write = RunWrite::default();
    match save {
        Save::Begin { entry } | Save::Settle { entry } => {
            write.entry = Some(entry);
            write.expires_at = Some(expires_at);
        }
        Save::Interrupt { state } => {
            write.state = Some(state);
            write.status = Some(RunStatus::Interrupted);
        }
        Save::End { state, end } => {
            write.state = Some(state);
            write.status = Some(RunStatus::Ended);
            write.end = Some(end);
        }
        Save::Checkpoint { state, .. } => {
            write.state = Some(state);
            write.expires_at = Some(expires_at);
        }
        _ => return None,
    }
    Some(write)
}
