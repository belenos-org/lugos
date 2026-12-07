// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Governance for lugos stores and runs: views of managed stores bound to a tenant scope
//! ([`scoped`]), audit entries for the decisions of an agent, a desk and the stores
//! ([`audited_agent`], [`audited_desk`], [`audited`]), erasure by subject ([`forget`]), and
//! stores whose content is sealed with the caller's keys ([`encrypted`]).
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::audit::AuditEntry;
pub use domain::keys::{CipherError, Envelope};
pub use runtime::audit::{AuditContent, AuditFailed, AuditOptions, AuditSink};
pub use runtime::audited_agent::{AuditedAgent, AuditedRunHandle, audited_agent};
pub use runtime::audited_desk::{AuditedDesk, audited_desk};
pub use runtime::audited_store::{Audited, audited};
pub use runtime::encrypted::{EncryptOptions, Encrypted, encrypted};
pub use runtime::forget::{ForgetStores, Forgotten, forget};
pub use runtime::keys::{CurrentKey, KeyRing};
pub use runtime::managed::{ManagedConversationStoreShape, ManagedKind};
pub use runtime::scoped::{
    ApprovalStoreView, ConversationStoreView, RunStoreView, Scoped, ScopedLifecycle, scoped,
};
