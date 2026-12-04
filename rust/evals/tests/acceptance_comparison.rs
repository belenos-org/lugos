// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/comparison.test.ts
//!
//! FR-EVL16: comparing two reports (ADR 0014, section 8), with the reference values of ADR 0014,
//! section 7, and a bootstrap worked by hand, written here as constants.

use lugos_core::ErrorCode;
use lugos_evals::{
    CaseScores, CompareOptions, GoldenSetReport, RandomSource, ScoreResult, Unpaired, UnpairedIds,
    compare_reports, format_comparison,
};

// Reference value of ADR 0014, section 7: m+ = 1, m− = 7.
const SIGN_TEST_1_7: f64 = 0.0703125;

type Scores = Vec<(String, Vec<(&'static str, ScoreResult)>)>;

/// A report of `scores`, cases in the given order; compare_reports reads only the case scores.
fn report(scores: &Scores) -> GoldenSetReport {
    let results = scores
        .iter()
        .map(|(case_id, by_scorer)| CaseScores {
            case_id: case_id.clone(),
            scores: by_scorer.iter().map(|(name, s)| ((*name).to_owned(), s.clone())).collect(),
            ..CaseScores::default()
        })
        .collect::<Vec<_>>();
    GoldenSetReport { cases: results.len() as u64, results, ..GoldenSetReport::default() }
}

fn one(
    case_id: &str,
    scorer: &'static str,
    score: f64,
) -> (String, Vec<(&'static str, ScoreResult)>) {
    (case_id.to_owned(), vec![(scorer, ScoreResult::scored(score))])
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 5e-13, "{actual} is not close to {expected}");
}

fn options(
    random: Option<RandomSource>,
    resamples: Option<u64>,
    level: Option<f64>,
) -> CompareOptions {
    let mut options = CompareOptions::default();
    options.random = random;
    options.resamples = resamples;
    options.level = level;
    options
}

fn sequence() -> RandomSource {
    let draws = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.0, 0.5, 0.99];
    let mut next = 0;
    Box::new(move || {
        let draw = draws[next % draws.len()];
        next += 1;
        draw
    })
}

/// FR-EVL16: given two reports with paired, unpaired and tied cases, when compareReports runs,
/// then the mean differences, improved and regressed cases, unpaired ids and sign-test p equal the
/// reference values, the bootstrap interval comes only with random and resamples and repeats with
/// the same sequence, and formatComparison is deterministic
#[test]
fn reports_compare_against_the_reference_values() {
    let mut base: Scores = vec![
        one("up", "quality", 0.0),
        one("tie", "quality", 1.0),
        one("only-base", "quality", 1.0),
        (
            "not-scored".to_owned(),
            vec![("quality", ScoreResult::scored(1.0)), ("old", ScoreResult::scored(1.0))],
        ),
    ];
    let mut candidate: Scores = vec![
        one("up", "quality", 1.0),
        one("tie", "quality", 1.0),
        one("only-candidate", "quality", 0.0),
        (
            "not-scored".to_owned(),
            vec![
                (
                    "quality",
                    ScoreResult::not_scored("judge failed")
                        .with_code(lugos_evals::NotScoredCode::JudgeFailed),
                ),
                ("fresh", ScoreResult::scored(1.0)),
            ],
        ),
    ];
    for index in 1..=7 {
        base.push(one(&format!("down-{index}"), "quality", 1.0));
        candidate.push(one(&format!("down-{index}"), "quality", 0.5));
    }

    let comparison =
        compare_reports(&report(&base), &report(&candidate), CompareOptions::default())
            .expect("a comparison");

    let quality = &comparison.scorers["quality"];
    // 9 pairs: one +1, seven −0.5 and one tie.
    assert_eq!(quality.pairs, 9);
    close(quality.mean_difference.expect("a mean"), -2.5 / 9.0);
    assert_eq!(quality.improved, vec!["up"]);
    assert_eq!(quality.regressed, (1..=7).map(|i| format!("down-{i}")).collect::<Vec<_>>());
    close(quality.sign_test_p, SIGN_TEST_1_7);
    assert_eq!(quality.interval, None);
    let pair = |base: &str, candidate: &str| Unpaired {
        base: vec![base.to_owned()],
        candidate: vec![candidate.to_owned()],
    };
    assert_eq!(
        comparison.unpaired,
        UnpairedIds { cases: pair("only-base", "only-candidate"), scorers: pair("old", "fresh") }
    );
    let again = compare_reports(&report(&base), &report(&candidate), CompareOptions::default())
        .expect("a comparison");
    assert_eq!(format_comparison(&comparison), format_comparison(&again));
    assert!(
        format_comparison(&comparison).contains("| quality | 9 | -0.278 | 1 | 7 | 0.0703 | — |")
    );

    // A scorer name cannot break the table.
    let piped = compare_reports(
        &report(&vec![one("a", "x|y", 0.0)]),
        &report(&vec![one("a", "x|y", 1.0)]),
        CompareOptions::default(),
    )
    .expect("a comparison");
    assert!(format_comparison(&piped).contains("| x\\|y | 1 |"));

    // The bootstrap, worked by hand: differences [+1, −0.5, 0] in base order; B = 4 resamples of
    // 3 draws, index floor(r × 3). The draws pick (0,0,0), (1,1,1), (2,2,2) and (0,1,2): means
    // 1, −0.5, 0 and 1/6, sorted −0.5, 0, 1/6, 1. At level 0.5 the nearest ranks are
    // ⌈4 × 0.25⌉ = 1 and ⌈4 × 0.75⌉ = 3: the interval is [−0.5, 1/6].
    let small_base = report(&vec![one("a", "q", 0.0), one("b", "q", 1.0), one("c", "q", 1.0)]);
    let small_candidate = report(&vec![one("a", "q", 1.0), one("b", "q", 0.5), one("c", "q", 1.0)]);
    let first = compare_reports(
        &small_base,
        &small_candidate,
        options(Some(sequence()), Some(4), Some(0.5)),
    )
    .expect("a comparison");
    let again = compare_reports(
        &small_base,
        &small_candidate,
        options(Some(sequence()), Some(4), Some(0.5)),
    )
    .expect("a comparison");

    let interval = first.scorers["q"].interval.expect("an interval");
    close(interval[0], -0.5);
    close(interval[1], 1.0 / 6.0);
    assert_eq!(again, first);
    let out_of_range = compare_reports(
        &small_base,
        &small_candidate,
        options(Some(Box::new(|| 1.0)), Some(4), None),
    );
    assert_eq!(out_of_range.expect_err("random returned 1").code, ErrorCode::ConfigInvalid);
    // A `resamples` of 2.5 cannot be written: it is a `u64` (divergence D-10).
    for (resamples, level) in [(0, None), (4, Some(0.0)), (4, Some(1.0)), (4, Some(5.0))] {
        let bad = options(Some(Box::new(|| 0.0)), Some(resamples), level);
        let error = compare_reports(&small_base, &small_candidate, bad).expect_err("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }

    // A balanced comparison of many cases stays at p = 1: no underflow to 0 past 1,074 pairs.
    let many = |up: usize, down: usize| {
        let (mut before, mut after): (Scores, Scores) = (Vec::new(), Vec::new());
        for index in 0..up + down {
            let rose = index < up;
            before.push(one(&format!("c{index}"), "q", if rose { 0.0 } else { 1.0 }));
            after.push(one(&format!("c{index}"), "q", if rose { 1.0 } else { 0.0 }));
        }
        compare_reports(&report(&before), &report(&after), CompareOptions::default())
            .expect("a comparison")
            .scorers["q"]
            .sign_test_p
    };
    assert_eq!(many(550, 550), 1.0);
    assert!(many(1000, 1100) > 0.01);
    assert_eq!(many(0, 2000), 0.0);
}
