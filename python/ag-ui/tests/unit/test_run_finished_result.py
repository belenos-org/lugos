# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""RUN_FINISHED's `result` (ADR 0026, section 8; `lugos-7hl`).

AG-UI's schema (`conformance/ag-ui/schema.json`) forbids `null` as `RunFinishedEvent.result`, so
a run whose output is JSON `null` finishes without `result`, as one with no output does. Python
has no JSON-schema validator: the test reads the properties the schema declares never `null` and
checks the written event against them, and the `interop` stage validates Python's streams against
`conformance/ag-ui/schema.json` (FR-PRO8). Its reference counterpart,
`packages/ag-ui/test/unit/run-finished-result.test.ts`, is not at the pin yet; its title is
carried verbatim.
"""

from lugos.ag_ui import RunFinishedEvent, agui_event_to_json, agui_events
from lugos.core import UNSET, Absent, JsonValue, RunFinished, RunStarted
from lugos.testing import OfflineTestCase

from ..support.fixtures import ROOT, as_object, read_json

SCHEMA = ROOT / "conformance" / "ag-ui" / "schema.json"


def _never_null() -> list[str]:
    """Return the properties of RunFinishedEvent that the AG-UI schema declares never `null`."""
    properties = as_object(
        as_object(as_object(read_json(SCHEMA)["$defs"])["RunFinishedEvent"])["properties"]
    )
    return [
        key for key, rule in properties.items() if as_object(rule).get("not") == {"type": "null"}
    ]


class RunFinishedResultTest(OfflineTestCase):
    """agui_events leaves `result` out of RUN_FINISHED unless the run has a non-null output."""

    def test_result(self) -> None:
        """FR-PMD19: given runs ending with output null, with no output and with output "Done.",
        when aguiEvents maps each, then every RUN_FINISHED passes the AG-UI schema, null and absent
        give no result, and the value gives result "Done."
        """
        never_null = _never_null()
        self.assertIn("result", never_null)
        cases: list[tuple[JsonValue | Absent, JsonValue | Absent]] = [
            (None, UNSET),
            (UNSET, UNSET),
            ("Done.", "Done."),
        ]
        for output, expected in cases:
            mapped = agui_events(
                events=[
                    RunStarted(run_id="lugos-1", agent="a"),
                    RunFinished(stop_reason="end", output=output),
                ],
                thread_id="t1",
                run_id="r1",
            )
            self.assertEqual([event.TYPE for event in mapped], ["RUN_STARTED", "RUN_FINISHED"])
            finished = mapped[1]
            assert isinstance(finished, RunFinishedEvent)
            written = agui_event_to_json(finished)
            nulls = [key for key in never_null if key in written and written[key] is None]
            self.assertEqual((output, nulls), (output, []))
            self.assertEqual((output, finished.result), (output, expected))
            self.assertEqual((output, "result" in written), (output, expected is not UNSET))
            self.assertEqual((written["threadId"], written["runId"]), ("t1", "r1"))
