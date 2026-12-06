# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The evals fixtures (ADR 0018, section 13; FR-LANG30, FR-LANG31).

Each folder of `conformance/fixtures/evals/` holds a golden set: `dataset.jsonl` is what the
reference's `formatCases` writes for its cases, `report.json` the canonical text of its report,
and `report.md` the reference's `formatReport` of that report. The cases below are those of
`scripts/conformance/wave2/evals.ts`, written by hand. Each golden set also runs end to end: its
`setup.json` through the data-driven runner of `tests/support/runs.py`, scored by its scorers.
"""

import json
from collections.abc import Mapping
from pathlib import Path

from lugos.core import JsonValue, RunHandle
from lugos.evals import (
    EvalCase,
    Expected,
    JsonCase,
    Scorer,
    TrajectoryEntry,
    exact_match,
    format_cases,
    format_report,
    includes,
    json_match,
    read_cases,
    regex_match,
    report_from_json,
    report_to_json,
    run_golden_set,
    trajectory_match,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase, canonical

from ..support.runs import agent_of, as_int, as_list, as_object, as_str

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


def _scorer(setup: Mapping[str, JsonValue]) -> Scorer[EvalCase]:
    """Return the scorer of a `setup.json` entry."""
    match setup["scorer"]:
        case "exactMatch":
            return exact_match()
        case "includes":
            return includes()
        case "regexMatch":
            return regex_match()
        case "jsonMatch":
            return json_match(ignore=[as_str(key) for key in as_list(setup["ignore"])])
        case "trajectoryMatch":
            assert setup["order"] == "same" and setup["args"] == "exact", "the fixtures' modes"
            return trajectory_match("same", args="exact")
        case other:
            raise AssertionError(f"unknown scorer {other!r}")


class GoldenSetsEndToEndTest(OfflineAsyncTestCase):
    """Every evals fixture's golden set runs and scores as the reference's."""

    async def test_golden_sets(self) -> None:
        """FR-LANG31: given each golden set's setup.json, when its cases (read from dataset.jsonl)
        run through the data-driven runner and run_golden_set scores them, then the report is
        report.json's
        """
        for name in CASES:
            with self.subTest(fixture=name):
                folder = EVALS / name
                holder = json.loads((folder / "setup.json").read_text("utf-8"))
                setup = as_object(json.loads(holder["setup"]))
                runs = as_object(setup["runs"])

                def run(
                    case: JsonCase, trial: int, runs: Mapping[str, JsonValue] = runs
                ) -> RunHandle:
                    given = as_object(runs[f"{case.id}/{trial}"])
                    return agent_of(given).run(as_str(given["input"]))

                trials, pass_at = setup.get("trials"), setup.get("passAt")
                report = await run_golden_set(
                    cases=read_cases((folder / "dataset.jsonl").read_text("utf-8")),
                    run=run,
                    scorers=[_scorer(as_object(item)) for item in as_list(setup["scorers"])],
                    trials=None if trials is None else as_int(trials),
                    pass_at=None if pass_at is None else as_int(pass_at),
                    run_ids=setup.get("runIds") is True,
                )

                text = json.loads((folder / "report.json").read_text("utf-8"))["report"]
                self.assertEqual(canonical(report_to_json(report)), text)
