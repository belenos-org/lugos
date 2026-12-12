// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure layer: the events, the check of a request body, the mapping, the SSE framing, the
//! routes' paths and the checks of a resume.

pub(crate) mod events;
pub(crate) mod framing;
pub(crate) mod input;
pub(crate) mod mapping;
pub(crate) mod paths;
pub(crate) mod resume;
