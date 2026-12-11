// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The tools of an MCP 2026-07-28 server as lugos tools (ADR 0010; ADR 0027, section 3).
//!
//! [`connect_mcp`] speaks the protocol on the wire, over the caller's
//! [`HttpTransport`](lugos_core::HttpTransport), without an MCP SDK; nothing else in this crate
//! reaches the network.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::errors::McpError;
pub use domain::tools::McpToolInfo;
pub use runtime::connect::{
    ApprovalFn, HeadersFn, InfoFn, McpConnection, McpOptions, MetaFn, NeedsApproval, connect_mcp,
};
