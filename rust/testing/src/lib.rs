// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Test helpers of lugos. This is the tracer (M15 T12b): canonical JSON and sequential ids.
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod canonical;
mod ids;

pub use canonical::canonical;
pub use ids::{SequentialIds, sequential_ids};
