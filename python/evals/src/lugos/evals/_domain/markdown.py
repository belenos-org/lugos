# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Renders a golden-set report as Markdown (ADR 0007, section 5).

The output depends only on the report's values: scorers sorted by name, cases in the report's
order, no time, no environment.
"""

import re
from decimal import ROUND_HALF_UP, Decimal

from .json import WHITESPACE
from .report import GoldenSetReport, by_name
from .score import Scored, ScoreResult

_BREAK = re.compile(f"[{WHITESPACE}]*[\r\n]+[{WHITESPACE}]*")


def fixed(value: float, digits: int) -> str:
    """Write `value` as ECMAScript's `toFixed(digits)` does: an exact tie rounds away from zero."""
    text = str(Decimal(abs(value)).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_UP))
    return ("-" if value < 0 else "") + text


def cell(text: str) -> str:
    """Escape a table cell's pipes and fold its line breaks, so a value cannot break the table."""
    return _BREAK.sub(" ", text.replace("\\", "\\\\").replace("|", "\\|"))


def _row(cells: list[str]) -> str:
    return f"| {' | '.join(cells)} |"


def _score(result: ScoreResult | None) -> str:
    return fixed(result.score, 3) if isinstance(result, Scored) else "not scored"


def _mean(mean: float | None) -> str:
    return "no scored case" if mean is None else fixed(mean, 3)


def format_report(report: GoldenSetReport) -> str:
    """Render `report` as Markdown.

    The case count, one row per scorer with its mean (three decimals, `no scored case` when
    none), scored and not-scored counts, then one row per case, then, when the report has
    summaries, one row per summary scorer.
    """
    scorers = by_name(report.scorers)
    names = [name for name, _ in scorers]
    lines = [
        "# Golden-set report",
        "",
        f"Cases: {report.cases}",
        "",
        "## Scorers",
        "",
        _row(["Scorer", "Mean", "Scored", "Not scored"]),
        _row(["---", "---:", "---:", "---:"]),
        *(
            _row([cell(name), _mean(s.mean), f"{s.scored}", f"{s.not_scored}"])
            for name, s in scorers
        ),
        "",
        "## Cases",
        "",
        _row(["Case", *map(cell, names)]),
        _row(["---", *("---:" for _ in names)]),
        *(
            _row([cell(r.case_id), *(_score(r.scores.get(n)) for n in names)])
            for r in report.results
        ),
    ]
    if report.summaries is not None:
        lines += ["", "## Summaries", "", _row(["Summary", "Score"]), _row(["---", "---:"])]
        lines += [_row([cell(name), _score(result)]) for name, result in by_name(report.summaries)]
    return "\n".join([*lines, ""])
