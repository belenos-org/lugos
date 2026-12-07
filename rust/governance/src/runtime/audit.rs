// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The audit sink and the options of the audit wrappers (ADR 0017, section 6): an entry is
//! awaited, and a sink failure is fail-closed, as `audit_failed`.

use crate::domain::audit::AuditEntry;
use futures::future::BoxFuture;
use lugos_core::{BoxError, Clock, SerializableError};
use std::error::Error;
use std::fmt;
use std::sync::Arc;

/// Receives each entry; awaited, and a failure is fail-closed (`audit_failed`).
pub type AuditSink =
    Arc<dyn Fn(AuditEntry) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync>;

/// Whether entries hold free-text reasons, which are content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[non_exhaustive]
pub enum AuditContent {
    /// No content: the default.
    #[default]
    None,
    /// The reasons of decisions, requests and denials, in `reason`.
    Entry,
}

/// The options of the audit wrappers: the sink and the clock of each entry's `at`, then optional
/// fields. Start from [`AuditOptions::new`] and assign fields.
#[derive(Clone)]
#[non_exhaustive]
pub struct AuditOptions {
    /// Receives each entry.
    pub sink: AuditSink,
    /// The time of each entry, `at`: required, as nothing in this crate reads the time.
    pub clock: Arc<dyn Clock>,
    /// Who starts or resumes the runs, deletes or prunes: build the wrapper per request.
    pub actor: Option<String>,
    /// The tenant of the agent's and the desk's entries.
    pub tenant: Option<String>,
    /// Whether entries hold free-text reasons.
    pub content: AuditContent,
}

impl AuditOptions {
    /// Options giving each entry to `sink`, timed by `clock`, with no actor, no tenant and no
    /// content.
    pub fn new(
        sink: impl Fn(AuditEntry) -> BoxFuture<'static, Result<(), BoxError>> + Send + Sync + 'static,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self { sink: Arc::new(sink), clock, actor: None, tenant: None, content: AuditContent::None }
    }

    pub(crate) fn content(&self) -> bool {
        self.content == AuditContent::Entry
    }

    /// Gives the sink `fields` with the time, the wrapper's actor and `tenant`, and awaits it; a
    /// sink failure is `audit_failed`.
    pub(crate) async fn send(
        &self,
        mut fields: AuditEntry,
        tenant: Option<&str>,
    ) -> Result<(), AuditFailed> {
        fields.at = self.clock.now();
        fields.tenant = tenant.map(str::to_owned);
        if self.actor.is_some() {
            fields.actor_first = true;
            fields.actor = fields.actor.or_else(|| self.actor.clone());
        }
        (self.sink)(fields).await.map_err(AuditFailed)
    }
}

impl fmt::Debug for AuditOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("AuditOptions").finish_non_exhaustive()
    }
}

/// The audit sink refused an entry: the reference's `LugosError` coded `audit_failed`, whose
/// source is the sink's error.
#[derive(Debug)]
pub struct AuditFailed(pub BoxError);

impl AuditFailed {
    /// The reference's code, `audit_failed`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        "audit_failed"
    }

    /// The failure as `run.error` carries it.
    #[must_use]
    pub fn serializable(&self) -> SerializableError {
        SerializableError {
            name: "LugosError".to_owned(),
            message: self.message(),
            code: Some(self.code().to_owned()),
        }
    }

    fn message(&self) -> String {
        format!("the audit sink refused an entry: {}", self.0)
    }
}

impl fmt::Display for AuditFailed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message())
    }
}

impl Error for AuditFailed {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(self.0.as_ref())
    }
}
