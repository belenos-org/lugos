// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Erasure by subject (ADR 0017, sections 3 and 4): every record whose labels match, runs first,
//! then approvals, then conversations, so that no decided request can be decided again.

use lugos_core::{BoxError, LugosError};
use lugos_hitl::{Deleted, LabelsShape, LifecycleShape, ListQueryShape, ScopeShape};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// The managed stores [`forget`] deletes from; each is optional. Start from
/// `ForgetStores::default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct ForgetStores {
    /// The run store.
    pub runs: Option<Arc<dyn LifecycleShape>>,
    /// The approval store.
    pub approvals: Option<Arc<dyn LifecycleShape>>,
    /// The conversation store.
    pub conversations: Option<Arc<dyn LifecycleShape>>,
}

/// The ids [`forget`] deleted, per kind.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[non_exhaustive]
pub struct Forgotten {
    /// The deleted runs.
    pub runs: Vec<String>,
    /// The deleted approval units, by run id.
    pub approvals: Vec<String>,
    /// The deleted conversations.
    pub conversations: Vec<String>,
}

/// Deletes every record of `stores` whose labels include `labels`, under `scope`: runs first,
/// then approvals, then conversations. It is not atomic with runs in flight.
///
/// # Errors
///
/// A `config_invalid` error for empty `labels`, so that a forgotten argument never erases a
/// tenant; a store's error.
pub async fn forget(
    stores: &ForgetStores,
    labels: &LabelsShape,
    scope: &ScopeShape,
) -> Result<Forgotten, BoxError> {
    if labels.is_empty() {
        let message = "forget needs record labels: empty labels match every record";
        return Err(LugosError::config(message).into());
    }
    let sweep = async |store: &Option<Arc<dyn LifecycleShape>>| -> Result<Vec<String>, BoxError> {
        let mut deleted = Vec::new();
        let Some(store) = store else { return Ok(deleted) };
        let mut query = ListQueryShape::new(1_000);
        query.labels = labels.clone();
        loop {
            let page = store.list(&query, scope).await?;
            for item in page.items {
                if store.delete(&item.id, scope).await? == Deleted::Ok {
                    deleted.push(item.id);
                }
            }
            match page.cursor {
                Some(cursor) => query.cursor = Some(cursor),
                None => return Ok(deleted),
            }
        }
    };
    let runs = sweep(&stores.runs).await?;
    let approvals = sweep(&stores.approvals).await?;
    let conversations = sweep(&stores.conversations).await?;
    Ok(Forgotten { runs, approvals, conversations })
}
