// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A fixed clock.

use lugos_core::Clock;
use std::sync::atomic::{AtomicU64, Ordering};

/// A clock that starts at a fixed time and advances by a fixed step at each reading.
#[derive(Debug)]
pub struct FixedClock {
    next: AtomicU64,
    step: u64,
}

/// A clock whose `now()` returns `start`, then advances by `step` milliseconds on each call; with
/// a step of 0 it never advances.
///
/// ```
/// use lugos_core::Clock;
/// let clock = lugos_testing::fixed_clock(10, 5);
/// assert_eq!([clock.now(), clock.now()], [10, 15]);
/// ```
pub fn fixed_clock(start: u64, step: u64) -> FixedClock {
    FixedClock { next: AtomicU64::new(start), step }
}

impl Clock for FixedClock {
    fn now(&self) -> u64 {
        self.next.fetch_add(self.step, Ordering::SeqCst)
    }
}
