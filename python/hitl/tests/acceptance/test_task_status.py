# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/task-status.test.ts
"""Run status and task statuses (ADR 0008, section 7): FR-TS1 to FR-TS3.

Against the vendored MCP Tasks and A2A 1.0.1 enums quoted with their sources.
"""

from collections.abc import Iterable
from dataclasses import replace

from lugos.core import ErrorEnd, Lease, RunRecord, SerializableError, StopEnd
from lugos.hitl import (
    Failed,
    Finished,
    FinishedStopReason,
    RunStatus,
    Unfinished,
    a2a_task_state,
    mcp_task_status,
    run_status,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support.runs import interrupted_run
from ..support.task_states import (
    A2A_LINES,
    A2A_REVISION,
    A2A_TASK_STATE_SOURCE,
    MCP_TASK_STATUS_SOURCES,
    a2a_states,
    mcp_values,
)

ERROR = SerializableError(name="LugosError", message="The model failed.", code="model_failed")

STATUSES: tuple[RunStatus, ...] = (
    Unfinished(kind="running"),
    Unfinished(kind="stranded"),
    Unfinished(kind="interrupted"),
    Finished(stop_reason="end", output="Done."),
    Finished(stop_reason="max_steps"),
    Finished(stop_reason="budget"),
    Finished(stop_reason="denied"),
    Finished(stop_reason="aborted"),
    Failed(error=ERROR),
)
"""Every run status, `finished` with each stop reason but `interrupted`."""

MCP_UNUSED = ["failed"]
A2A_UNUSED = ["TASK_STATE_UNSPECIFIED", "TASK_STATE_SUBMITTED", "TASK_STATE_AUTH_REQUIRED"]


def label(status: RunStatus) -> str:
    """Name a status in the reference's words."""
    match status:
        case Finished():
            return f"finished: {status.stop_reason}"
        case Failed():
            return "failed"
        case Unfinished():
            return status.kind


def ordered(values: Iterable[str]) -> list[str]:
    """Return the distinct values, sorted."""
    return sorted(set(values))


class TaskStatusesTest(OfflineTestCase):
    """Task statuses."""

    def test_mcp_task_status(self) -> None:
        """FR-TS1: given every run status and a fixture of the MCP TaskStatus values as each source
        writes them, when mcpTaskStatus maps each, then the two sources give the same set, the
        values are those of ADR 0008 section 7 and in that set, terminal statuses map to completed
        or cancelled, interrupted to input_required, running and stranded to working, and failed is
        never produced and listed as deliberately unused
        """
        spec, schema = MCP_TASK_STATUS_SOURCES
        source = ordered(mcp_values(spec))
        self.assertEqual(len(source), 5)
        self.assertEqual(ordered(mcp_values(schema)), source)
        mapped = {label(status): mcp_task_status(status) for status in STATUSES}
        self.assertEqual(
            mapped,
            {
                "running": "working",
                "stranded": "working",
                "interrupted": "input_required",
                "finished: end": "completed",
                "finished: max_steps": "completed",
                "finished: budget": "completed",
                "finished: denied": "completed",
                "finished: aborted": "cancelled",
                "failed": "completed",
            },
        )
        produced = ordered(mapped.values())
        for value in produced:
            self.assertIn(value, source)
        self.assertNotIn("failed", produced)
        self.assertEqual(ordered([*produced, *MCP_UNUSED]), source)

    def test_a2a_task_state(self) -> None:
        """FR-TS2: given the same statuses and a fixture of A2A TaskState names with its source, its
        terminal set and its interrupted set, when a2aTaskState maps each, then the values are those
        of ADR 0008 section 7, each is in the fixture, terminal statuses map into the terminal set
        and interrupted to TASK_STATE_INPUT_REQUIRED, TASK_STATE_REJECTED only for denied, and
        UNSPECIFIED, SUBMITTED and AUTH_REQUIRED are never produced and listed as deliberately
        unused
        """
        self.assertEqual((A2A_REVISION, A2A_LINES), ("v1.0.1 (3303592)", "187-208"))
        states = a2a_states(A2A_TASK_STATE_SOURCE)
        self.assertEqual(len(states.names), 9)
        self.assertEqual(
            states.terminal,
            [
                "TASK_STATE_COMPLETED",
                "TASK_STATE_FAILED",
                "TASK_STATE_CANCELED",
                "TASK_STATE_REJECTED",
            ],
        )
        self.assertEqual(
            states.interrupted, ["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"]
        )
        mapped = {label(status): a2a_task_state(status) for status in STATUSES}
        self.assertEqual(
            mapped,
            {
                "running": "TASK_STATE_WORKING",
                "stranded": "TASK_STATE_WORKING",
                "interrupted": "TASK_STATE_INPUT_REQUIRED",
                "finished: end": "TASK_STATE_COMPLETED",
                "finished: max_steps": "TASK_STATE_FAILED",
                "finished: budget": "TASK_STATE_FAILED",
                "finished: denied": "TASK_STATE_REJECTED",
                "finished: aborted": "TASK_STATE_CANCELED",
                "failed": "TASK_STATE_FAILED",
            },
        )
        for value in mapped.values():
            self.assertIn(value, states.names)
        for status in STATUSES:
            if isinstance(status, Finished | Failed):
                self.assertIn(a2a_task_state(status), states.terminal)
        rejected = [(key, value) for key, value in mapped.items() if value == "TASK_STATE_REJECTED"]
        self.assertEqual(rejected, [("finished: denied", "TASK_STATE_REJECTED")])
        produced = ordered(mapped.values())
        for value in A2A_UNUSED:
            self.assertNotIn(value, produced)
        self.assertEqual(ordered([*produced, *A2A_UNUSED]), ordered(states.names))


class RunStatusTest(OfflineAsyncTestCase):
    """runStatus."""

    async def test_run_status(self) -> None:
        """FR-TS3: given run records running with a lease expiring at T read at T − 1 and at T,
        running without a lease, interrupted, ended with each stop reason and an output, and ended
        with an error, when runStatus reads each, then running, then stranded at T, stranded,
        interrupted, finished with the stop reason and output, and failed with the error
        """  # noqa: RUF002 (the reference title's minus sign, verbatim)
        state = (await interrupted_run(["publish"])).first.state
        record = RunRecord(
            run_id=state.run_id, state=state, status="running", version=1, journal=()
        )
        t = 10_000
        leased = replace(record, lease=Lease(owner="id-9", expires_at=t))
        self.assertEqual(run_status(leased, t - 1), Unfinished(kind="running"))
        self.assertEqual(run_status(leased, t), Unfinished(kind="stranded"))
        self.assertEqual(run_status(record, t), Unfinished(kind="stranded"))
        interrupted = replace(record, status="interrupted")
        self.assertEqual(run_status(interrupted, t), Unfinished(kind="interrupted"))
        reasons: tuple[FinishedStopReason, ...] = (
            "end",
            "max_steps",
            "budget",
            "denied",
            "aborted",
        )
        for stop_reason in reasons:
            end = StopEnd(stop_reason=stop_reason, output={"answer": stop_reason})
            self.assertEqual(
                run_status(replace(record, status="ended", end=end), t),
                Finished(stop_reason=stop_reason, output={"answer": stop_reason}),
            )
        failed = replace(record, status="ended", end=ErrorEnd(error=ERROR))
        self.assertEqual(run_status(failed, t), Failed(error=ERROR))
