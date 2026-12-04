// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/draw-repeatable-random-values.test.ts
//!
//! Task: draw random values that are the same on every run, with `seeded_random`, so that a test
//! built on random inputs (shuffled tool results, sampled questions) is repeatable.

use lugos_testing::{SeededRandom, seeded_random};
use std::collections::BTreeSet;

/// given two generators with the same seed, when they draw, then they give the same sequence;
/// another seed gives another one
#[test]
fn the_same_seed_gives_the_same_sequence() {
    let draw = |seed: u32| {
        let mut random: SeededRandom = seeded_random(seed);
        (random.next_float(), random.int(1, 6), random.pick(&["a", "b", "c"]).copied())
    };
    assert_eq!(draw(42), draw(42));
    assert_ne!(draw(42), draw(43));
    // Small seeds differ too.
    assert_ne!(draw(1), draw(2));
}

/// given a generator, when it draws many values, then next() stays in [0, 1), int(min, max)
/// reaches both bounds, and pick reaches every element
#[test]
fn draws_stay_in_range_and_reach_every_value() {
    let mut random = seeded_random(7);
    for _ in 0..500 {
        let value = random.next_float();
        assert!((0.0..1.0).contains(&value));
        let int = random.int(-2, 3);
        assert!((-2..=3).contains(&int));
    }
    let ints: BTreeSet<i64> = (0..200).map(|_| random.int(1, 3)).collect();
    assert_eq!(ints, BTreeSet::from([1, 2, 3]));
    let picks: BTreeSet<&str> =
        (0..200).filter_map(|_| random.pick(&["x", "y", "z"]).copied()).collect();
    assert_eq!(picks, BTreeSet::from(["x", "y", "z"]));
}

/// given an empty array, when pick is called, then it throws
#[test]
fn picking_from_nothing_gives_none() {
    // Rust returns None where the reference throws: an empty slice has no element to give.
    assert_eq!(seeded_random(1).pick::<&str>(&[]), None);
}
