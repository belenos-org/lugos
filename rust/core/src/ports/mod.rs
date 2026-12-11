// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The interfaces lugos calls, which the caller or a provider implements, and the records they
//! keep. Asynchronous methods return boxed `Send` futures, so that the traits stay object-safe and
//! any executor can drive them.

use std::error::Error;

pub(crate) mod approval_store;
pub(crate) mod clock;
pub(crate) mod conversation_store;
pub(crate) mod embedding;
pub(crate) mod http;
pub(crate) mod ids;
pub(crate) mod middleware;
pub(crate) mod model;
pub(crate) mod run_store;
pub(crate) mod signal;
pub(crate) mod tool;
pub(crate) mod transcription;
pub(crate) mod vector;

/// The error an adapter's failed call returns: the runtime reports it, never inspects it.
pub type BoxError = Box<dyn Error + Send + Sync>;
