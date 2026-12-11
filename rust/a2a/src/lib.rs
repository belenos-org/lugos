// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A remote A2A 1.0 agent as one tool (ADR 0011; ADR 0027, section 4): its card read once, and
//! every tool call one blocking JSON-RPC `SendMessage`, written on the wire through the caller's
//! [`HttpTransport`](lugos_core::HttpTransport) only.
//!
//! No runtime, no socket, no timer: a tool call is aborted by its signal, which drops the request
//! future, or by dropping the run's residual tool calls. A 3xx answer is refused, never followed.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::card::{A2aCardInfo, A2aEndpoint, A2aSkill};
pub use domain::errors::A2aError;
pub use runtime::connect::{A2aConnection, A2aOptions, Headers, NeedsApproval, connect_a2a};
