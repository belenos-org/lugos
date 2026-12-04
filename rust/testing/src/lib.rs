// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Test helpers of lugos: canonical JSON, sequential ids and a seeded generator. The rest of the
//! wave-1 subset comes with M15 T14.
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod canonical;
mod ids;
mod random;

pub use canonical::canonical;
pub use ids::{SequentialIds, sequential_ids};
pub use random::{SeededRandom, seeded_random};
