# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`conformance/fixtures/hitl/run-status.json` (FR-LANG30).

Each case holds a run record read at a time, with the reference's `RunStatus`, MCP status and A2A
state; `RunStatus[finished].output` is present, `null` or absent.
"""

import json
from pathlib import Path

from lugos.core import JsonValue, run_record_from_json, run_record_to_json
from lugos.hitl import (
    a2a_task_state,
    mcp_task_status,
    run_status,
    run_status_from_json,
    run_status_to_json,
)
from lugos.testing import OfflineTestCase, canonical

FIXTURE = (
    Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "hitl" / "run-status.json"
)


def cases() -> list[tuple[str, JsonValue]]:
    """Return the fixture's cases: name and value."""
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return [(case["name"], json.loads(case["json"])) for case in fixture["cases"]]


class RunStatusFixtureTest(OfflineTestCase):
    """The run-status fixture."""

    def test_each_record_reads_as_the_reference_status(self) -> None:
        """FR-LANG31: given the run records of hitl/run-status.json, each read at its time, when
        run_status, mcp_task_status and a2a_task_state read them, then each case's status, MCP
        status and A2A state equal the reference's canonically, the output present, null and absent
        """
        found = cases()
        self.assertEqual(len(found), 12)
        for name, case in found:
            assert isinstance(case, dict)
            record = run_record_from_json(case["record"])
            now = case["now"]
            assert isinstance(now, int)
            status = run_status(record, now)
            actual: JsonValue = {
                "record": run_record_to_json(record),
                "now": now,
                "status": run_status_to_json(status),
                "mcp": mcp_task_status(status),
                "a2a": a2a_task_state(status),
            }
            self.assertEqual(canonical(actual), canonical(case), name)

    def test_each_run_status_keeps_its_json_form(self) -> None:
        """FR-LANG31: given each RunStatus of the fixture, when it is read and written back, then it
        equals the reference's JSON, a present null output kept as null
        """
        for name, case in cases():
            assert isinstance(case, dict)
            written = run_status_to_json(run_status_from_json(case["status"]))
            self.assertEqual(canonical(written), canonical(case["status"]), name)
