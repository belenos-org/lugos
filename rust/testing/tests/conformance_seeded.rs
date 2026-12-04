// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust seeded generator against the reference's draws (ADR 0018, section 3), so that
//! property tests in every language can share their cases.

use lugos_testing::seeded_random;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/seeded.json"
    );
    let text = std::fs::read_to_string(path).expect("conformance/fixtures/seeded.json is readable");
    serde_json::from_str(&text).expect("seeded.json is JSON")
}

/// Given conformance/fixtures/seeded.json, when seeded_random runs with its seed, then its first
/// draws equal the reference's, bit for bit
#[test]
fn every_seeded_draw() {
    let fixture = fixture();
    let seed = fixture["seed"].as_u64().expect("seed is an integer");
    let draws = fixture["draws"].as_array().expect("draws is an array");
    assert_eq!(draws.len(), 10_000);
    let mut random = seeded_random(u32::try_from(seed).expect("the seed fits in 32 bits"));
    for (index, draw) in draws.iter().enumerate() {
        let expected = draw.as_f64().expect("a draw is a number");
        assert_eq!(
            random.next_float().to_bits(),
            expected.to_bits(),
            "draw {index}"
        );
    }
}

/// Given a generator, when it draws integers and picks, then each integer stays in its bounds,
/// both bounds are reached, and a pick from an empty slice is None
#[test]
fn integers_and_picks() {
    let mut random = seeded_random(7);
    let drawn: Vec<i64> = (0..1_000).map(|_| random.int(-2, 2)).collect();
    assert!(drawn.iter().all(|value| (-2..=2).contains(value)));
    assert!(drawn.contains(&-2) && drawn.contains(&2));
    let items = ["a", "b", "c"];
    let mut again = seeded_random(7);
    let first = again.int(0, 2);
    let mut picker = seeded_random(7);
    assert_eq!(
        picker.pick(&items),
        items.get(usize::try_from(first).expect("in bounds"))
    );
    assert_eq!(picker.pick::<&str>(&[]), None);
}
