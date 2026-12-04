// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Sequential ids.

use lugos_core::IdGen;
use std::sync::atomic::{AtomicU64, Ordering};

/// Ids `<prefix>1`, `<prefix>2`, … in order, as the reference's `sequentialIds`.
#[derive(Debug, Default)]
pub struct SequentialIds {
    prefix: String,
    drawn: AtomicU64,
}

/// Returns ids `<prefix>1`, `<prefix>2`, … in order.
///
/// ```
/// use lugos_core::IdGen;
/// let ids = lugos_testing::sequential_ids("id-");
/// assert_eq!([ids.next_id(), ids.next_id()], ["id-1", "id-2"]);
/// ```
pub fn sequential_ids(prefix: &str) -> SequentialIds {
    SequentialIds {
        prefix: prefix.to_owned(),
        drawn: AtomicU64::new(0),
    }
}

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!(
            "{}{}",
            self.prefix,
            self.drawn.fetch_add(1, Ordering::SeqCst) + 1
        )
    }
}
