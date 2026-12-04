// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The transport layer: the caller's HTTP transport, the post that retries it, and the
//! hand-written encodings of the exchange (server-sent events, base64, multipart, the base URL).

pub(crate) mod base64;
pub(crate) mod base_url;
pub(crate) mod http;
pub(crate) mod multipart;
pub(crate) mod sse;
