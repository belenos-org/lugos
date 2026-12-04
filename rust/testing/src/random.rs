// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A seeded pseudo-random generator (mulberry32), the reference's `seededRandom`.

/// A deterministic sequence of pseudo-random draws: the same seed gives the same sequence in
/// every language (`conformance/fixtures/seeded.json`).
#[derive(Debug, Clone)]
pub struct SeededRandom {
    state: u32,
}

/// A generator whose draws depend only on `seed`.
///
/// ```
/// let mut random = lugos_testing::seeded_random(1414);
/// let draw = random.next_float();
/// assert!((0.0..1.0).contains(&draw));
/// ```
#[must_use]
pub fn seeded_random(seed: u32) -> SeededRandom {
    SeededRandom { state: seed }
}

impl SeededRandom {
    /// A float in [0, 1): the reference's `next()`.
    pub fn next_float(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6d2b_79f5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }

    /// An integer in [`min`, `max`].
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)] // as the reference
    pub fn int(&mut self, min: i64, max: i64) -> i64 {
        min + (self.next_float() * (max - min + 1) as f64).floor() as i64
    }

    /// One element of `items`, or `None` when it is empty (the reference throws).
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> Option<&'a T> {
        let last = i64::try_from(items.len()).ok()?.checked_sub(1)?;
        items.get(usize::try_from(self.int(0, last)).ok()?)
    }
}
