// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! lugos agents in an axum application (ADR 0029, section 5).
//!
//! [`lugos_router`] gives an [`axum::Router`] to nest or merge, over the router of `lugos-ag-ui`.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod runtime;

pub use runtime::router::lugos_router;
