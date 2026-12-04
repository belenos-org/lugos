// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The mapping layer: pure functions between lugos's values and the wire.

pub(crate) mod embedding;
pub(crate) mod errors;
pub(crate) mod messages_request;
pub(crate) mod messages_stream;
pub(crate) mod placement;
pub(crate) mod request;
pub(crate) mod responses_request;
pub(crate) mod responses_stream;
pub(crate) mod retry;
pub(crate) mod stream;
pub(crate) mod transcription;
pub(crate) mod usage;
