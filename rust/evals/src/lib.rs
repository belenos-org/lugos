// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Deterministic lugos scorers and golden-set reports: golden sets run with trials and bounded
//! concurrency, datasets as JSONL, reports as Markdown, thresholds, comparisons, agreement,
//! feedback records, cases from runs, the heuristics, judges on the caller's model, online
//! scoring, and the scorers of a run's tool calls, citations, sources and abstention. A run is
//! not scored rather than scored 0 when a scorer cannot judge it.
//!
//! Text this crate writes (JSONL, Markdown) is the reference's byte for byte: numbers are written
//! as ECMAScript writes them, and decimals rounded as `toFixed` rounds them. A JSON object held in
//! a case keeps its keys sorted, as `serde_json` keeps them (divergence D-12). `regex_match` reads
//! patterns with the `regex` crate, whose dialect is not ECMAScript's (divergence D-14).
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
pub use runtime::golden_set::{
    GoldenSet, RunEvents, RunFn, SummaryFn, SummaryInput, SummaryScorer, define_summary_scorer,
    run_golden_set,
};
pub use runtime::heuristics::{
    embedding_similarity, exact_match, includes, json_match, regex_match,
};
pub use runtime::judge::{
    JudgeOptions, JudgeScale, PairwiseCompare, PairwiseInput, PairwiseResult, PairwiseVerdict,
    judge_scorer, pairwise_judge, pairwise_scorer,
};
pub use runtime::online::{
    DropFn, ErrorFn, LinkFn, OnlineOptions, SampleFn, ScoredAgent, ScoredRunHandle, SinkFn,
    scored_agent,
};
pub use runtime::scorers::{
    CitationsOptions, ForbiddenSourceOptions, ScoreFn, ScoreFuture, Scorer, abstained_correctly,
    citations_in_context, define_scorer, no_forbidden_source, schema_valid, trajectory_match,
};
