# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Deterministic scorers for agent runs and golden-set reports. Only `__all__` is public."""

from ._domain.agreement import Agreement, LabelPair, agreement
from ._domain.cases import RunCase, case_from_run
from ._domain.comparison import (
    ReportComparison,
    ScorerComparison,
    Unpaired,
    compare_reports,
    format_comparison,
)
from ._domain.dataset import JsonCase, format_cases, read_cases
from ._domain.feedback import Feedback, FeedbackLink, feedback_from, format_feedback
from ._domain.markdown import format_report
from ._domain.passages import Passage
from ._domain.report import (
    CaseScores,
    GoldenSetReport,
    ScorerSummary,
    SuiteStats,
    TrialScores,
    TrialStats,
    report_from_json,
    report_to_json,
)
from ._domain.score import (
    EvalCase,
    Expected,
    NotScored,
    NotScoredCode,
    Scored,
    ScoredRun,
    ScoreResult,
    ScorerInput,
    TrajectoryEntry,
)
from ._domain.scorers import CitedAccessor, Forbidden
from ._domain.thresholds import ThresholdCheck, check_thresholds
from ._domain.trajectory import ArgsMode, ArgsRule, TrajectoryOrder
from ._runtime.golden_set import (
    SummaryInput,
    SummaryScorer,
    define_summary_scorer,
    run_golden_set,
)
from ._runtime.heuristics import (
    embedding_similarity,
    exact_match,
    includes,
    json_match,
    regex_match,
)
from ._runtime.judge import (
    JudgeOptions,
    JudgeScale,
    PairwiseCompare,
    PairwiseInput,
    PairwiseResult,
    PairwiseVerdict,
    PairwiseVerdicts,
    judge_scorer,
    pairwise_judge,
    pairwise_scorer,
)
from ._runtime.online import ScoredAgent, scored_agent
from ._runtime.scorers import (
    Scorer,
    abstained_correctly,
    citations_in_context,
    define_scorer,
    no_forbidden_source,
    schema_valid,
    trajectory_match,
)

__all__ = [
    "Agreement",
    "ArgsMode",
    "ArgsRule",
    "CaseScores",
    "CitedAccessor",
    "EvalCase",
    "Expected",
    "Feedback",
    "FeedbackLink",
    "Forbidden",
    "GoldenSetReport",
    "JsonCase",
    "JudgeOptions",
    "JudgeScale",
    "LabelPair",
    "NotScored",
    "NotScoredCode",
    "PairwiseCompare",
    "PairwiseInput",
    "PairwiseResult",
    "PairwiseVerdict",
    "PairwiseVerdicts",
    "Passage",
    "ReportComparison",
    "RunCase",
    "ScoreResult",
    "Scored",
    "ScoredAgent",
    "ScoredRun",
    "Scorer",
    "ScorerComparison",
    "ScorerInput",
    "ScorerSummary",
    "SuiteStats",
    "SummaryInput",
    "SummaryScorer",
    "ThresholdCheck",
    "TrajectoryEntry",
    "TrajectoryOrder",
    "TrialScores",
    "TrialStats",
    "Unpaired",
    "abstained_correctly",
    "agreement",
    "case_from_run",
    "check_thresholds",
    "citations_in_context",
    "compare_reports",
    "define_scorer",
    "define_summary_scorer",
    "embedding_similarity",
    "exact_match",
    "feedback_from",
    "format_cases",
    "format_comparison",
    "format_feedback",
    "format_report",
    "includes",
    "json_match",
    "judge_scorer",
    "no_forbidden_source",
    "pairwise_judge",
    "pairwise_scorer",
    "read_cases",
    "regex_match",
    "report_from_json",
    "report_to_json",
    "run_golden_set",
    "schema_valid",
    "scored_agent",
    "trajectory_match",
]
