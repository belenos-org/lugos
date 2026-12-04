// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/pin-the-clock-and-ids.test.ts
//!
//! Task: make a run repeatable by pinning its time and ids with `fixed_clock` and
//! `sequential_ids`. Two runs of one agent on them come with the runtime (M15 T15a).

use lugos_core::Clock;
use lugos_testing::{FixedClock, fixed_clock};

/// given fixedClock(start, step), when now() is read, then it returns start first and advances
/// by step on each reading; without a step it never advances
#[test]
fn a_fixed_clock_starts_at_start_and_advances_by_step() {
    let clock: FixedClock = fixed_clock(10, 5);
    assert_eq!([clock.now(), clock.now(), clock.now()], [10, 15, 20]);

    // The most common surprise: a clock without a step stays at start, so every duration is 0.
    let frozen = fixed_clock(1_767_225_600_000, 0);
    assert_eq!(frozen.now() - frozen.now(), 0);

    // Each clock keeps its own time.
    let a = fixed_clock(3, 0);
    let b = fixed_clock(100, 1);
    assert_eq!([a.now(), b.now(), a.now(), b.now()], [3, 100, 3, 101]);
}
