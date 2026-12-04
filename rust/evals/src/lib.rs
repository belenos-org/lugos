// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Deterministic lugos scorers and golden-set reports: datasets as JSONL, reports as Markdown,
//! thresholds, comparisons, agreement, feedback records, cases from runs, and the scorers of a
//! run's tool calls, citations, sources and abstention. A run is not scored rather than scored 0
//! when a scorer cannot judge it.
//!
//! Text this crate writes (JSONL, Markdown) is the reference's byte for byte: numbers are written
//! as ECMAScript writes them, and decimals rounded as `toFixed` rounds them. A JSON object held in
//! a case keeps its keys sorted, as `serde_json` keeps them (divergence D-11).
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::agreement::{Agreement, LabelPair, agreement};
pub use domain::cases::{RunCase, RunSource, case_from_run};
pub use domain::comparison::{
    CompareOptions, RandomSource, ReportComparison, ScorerComparison, Unpaired, UnpairedIds,
    compare_reports, format_comparison,
};
pub use domain::dataset::{format_cases, read_cases};
pub use domain::feedback::{Feedback, FeedbackLink, feedback_from, format_feedback};
pub use domain::markdown::format_report;
pub use domain::passages::Passage;
pub use domain::report::{
    CaseScores, GoldenSetReport, ScorerSummary, SuiteStats, TrialScores, TrialStats,
};
pub use domain::score::{
    EvalCase, Expected, NotScoredCode, Outcome, ScoreResult, ScoredRun, ScorerInput,
    TrajectoryEntry,
};
pub use domain::scorers::{AbstainedAccessor, CitedAccessor, Forbidden, PassagePredicate};
pub use domain::thresholds::{ThresholdCheck, check_thresholds};
pub use domain::trajectory::{
    ArgsComparator, ArgsMode, ArgsRule, TrajectoryOptions, TrajectoryOrder,
};
pub use runtime::scorers::{
    CitationsOptions, ForbiddenSourceOptions, ScoreFn, ScoreFuture, Scorer, abstained_correctly,
    citations_in_context, no_forbidden_source, trajectory_match,
};
