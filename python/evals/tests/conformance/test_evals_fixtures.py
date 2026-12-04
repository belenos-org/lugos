# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The evals fixtures (ADR 0018, section 13; FR-LANG30, FR-LANG31).

Each folder of `conformance/fixtures/evals/` holds a golden set: `dataset.jsonl` is what the
reference's `formatCases` writes for its cases, `report.json` the canonical text of its report,
and `report.md` the reference's `formatReport` of that report. The cases below are those of
`scripts/conformance/wave2/evals.ts`, written by hand.
"""

import json
from pathlib import Path

from lugos.evals import (
    EvalCase,
    Expected,
    TrajectoryEntry,
    format_cases,
    format_report,
    read_cases,
    report_from_json,
    report_to_json,
)
from lugos.testing import OfflineTestCase, canonical

EVALS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "evals"

CASES: dict[str, list[EvalCase]] = {
    "golden-set": [
        EvalCase(
            id="capital",
            expected=Expected(
                output="Paris",
                trajectory=(TrajectoryEntry(name="lookup", input={"city": "Paris"}),),
            ),
        ),
        EvalCase(
            id="record",
            expected=Expected(output={"city": "Lyon", "country": "France", "at": 1}),
        ),
        EvalCase(id="no | expected\nanswer", should_abstain=True),
    ],
    "trials": [
        EvalCase(id=name, expected=Expected(output="yes")) for name in ("steady", "flaky", "wrong")
    ],
}


class EvalsFixturesTest(OfflineTestCase):
    """Every evals fixture is reproduced byte for byte."""

    def test_fixtures(self) -> None:
        """FR-LANG31: given each evals fixture, when its cases are written and read back and its
        report is read and rendered, then dataset.jsonl and report.md are reproduced byte for
        byte and the report's JSON form is unchanged
        """
        self.assertEqual(sorted(path.name for path in EVALS.iterdir()), sorted(CASES))
        for name, cases in CASES.items():
            with self.subTest(fixture=name):
                folder = EVALS / name
                dataset = (folder / "dataset.jsonl").read_text("utf-8")
                self.assertEqual(format_cases(cases), dataset)
                read = read_cases(dataset)
                typed = [(case.id, case.should_abstain, case.expected) for case in read]
                self.assertEqual(typed, [(c.id, c.should_abstain, c.expected) for c in cases])
                self.assertEqual(format_cases(read), dataset)

                text = json.loads((folder / "report.json").read_text("utf-8"))["report"]
                report = report_from_json(json.loads(text))
                self.assertEqual(canonical(report_to_json(report)), text)
                self.assertEqual(format_report(report), (folder / "report.md").read_text("utf-8"))
