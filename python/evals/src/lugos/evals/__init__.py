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
from ._runtime.scorers import (
    Scorer,
    abstained_correctly,
    citations_in_context,
    no_forbidden_source,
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
    "LabelPair",
    "NotScored",
    "NotScoredCode",
    "Passage",
    "ReportComparison",
    "RunCase",
    "ScoreResult",
    "Scored",
    "ScoredRun",
    "Scorer",
    "ScorerComparison",
    "ScorerInput",
    "ScorerSummary",
    "SuiteStats",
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
    "feedback_from",
    "format_cases",
    "format_comparison",
    "format_feedback",
    "format_report",
    "no_forbidden_source",
    "read_cases",
    "report_from_json",
    "report_to_json",
    "trajectory_match",
]
