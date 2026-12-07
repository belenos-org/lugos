// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The wrappers: scoped views, audited stores, the audited agent and desk, erasure, and the
//! encrypting wrappers with their key ring and cipher.

pub(crate) mod audit;
pub(crate) mod audited_agent;
pub(crate) mod audited_desk;
pub(crate) mod audited_store;
pub(crate) mod cipher;
pub(crate) mod encrypted;
pub(crate) mod forget;
pub(crate) mod keys;
pub(crate) mod managed;
pub(crate) mod scoped;
