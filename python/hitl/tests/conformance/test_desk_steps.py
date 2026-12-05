# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`conformance/fixtures/hitl/steps/` with `target: "desk"` (FR-LANG30).

Each step starts from the store JSON the reference left at the step before, read with
`MemoryApprovalStore.from_json` as a new process would, calls one desk method at the step's time,
and must give the reference's outcome and leave the reference's store JSON, canonically. A step
therefore runs in Python on what the reference wrote, and the reference's next step runs on what
Python writes.
"""

from lugos.core import JsonValue
from lugos.hitl import MemoryApprovalStore, create_approvals
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock

from ..support.desk import (
    STEPS,
    events_from_json,
    input_from_json,
    options_from_json,
    outcome_json,
    readiness_json,
    record_json,
    records_json,
    steps_of,
    writes_json,
)


async def call(store: MemoryApprovalStore, now: int, step: dict[str, JsonValue]) -> JsonValue:
    """Run one desk call on `store` at `now`; return its outcome in the reference's JSON form."""
    desk = create_approvals(store=store, clock=fixed_clock(now))
    match step:
        case {"method": "record", "events": events, "options": options}:
            return writes_json(
                await desk.record(events_from_json(events), options_from_json(options))
            )
        case {"method": "answer", "requestId": str(request_id), "input": given}:
            return outcome_json(await desk.answer(request_id, input_from_json(given)))
        case {"method": "get", "requestId": str(request_id)}:
            return record_json(await desk.get(request_id))
        case {"method": "queue", "query": {"assignee": str(assignee)}}:
            return records_json(await desk.queue(assignee))
        case {"method": "resumeOptions", "runId": str(run_id), "options": {"agent": str(agent)}}:
            return readiness_json(await desk.resume_options(run_id, agent=agent))
        case {"method": "resumeOptions", "runId": str(run_id)}:
            return readiness_json(await desk.resume_options(run_id))
        case {"method": "release", "runId": str(run_id), "version": int(version)}:
            await desk.release(run_id, version)
            return None
        case {"method": "runAgent", "runId": str(run_id)}:
            return await desk.run_agent(run_id)
        case _:
            raise AssertionError(f"no desk method in {step!r}")


class DeskStepsTest(OfflineAsyncTestCase):
    """The desk steps of the wave-2 fixtures."""

    async def test_each_desk_step_gives_the_reference_outcome_and_store(self) -> None:
        """FR-LANG31: given the desk steps of hitl/steps (approve-later, ask, expire), each from the
        store JSON the reference left at the step before, when the Python desk calls the step's
        method at its time, then each outcome and each store JSON equal the reference's canonically
        """
        names = sorted(path.name for path in STEPS.iterdir())
        desk_fixtures: list[str] = []
        for name in names:
            target, steps = steps_of(name)
            if target != "desk":
                continue
            desk_fixtures.append(name)
            before: JsonValue = {"runs": [], "records": []}
            for index, step in enumerate(steps, start=1):
                store = MemoryApprovalStore.from_json(before)
                now, given = step["now"], step["call"]
                assert isinstance(now, int) and isinstance(given, dict)
                outcome = await call(store, now, given)
                at = f"{name} step {index}"
                self.assertEqual(canonical(outcome), canonical(step["outcome"]), f"{at}: outcome")
                self.assertEqual(
                    canonical(store.to_json()), canonical(step["store"]), f"{at}: store"
                )
                before = step["store"]
        self.assertEqual(desk_fixtures, ["approve-later.json", "ask.json", "expire.json"])
