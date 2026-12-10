# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A run the reference interrupted on an A2A `INPUT_REQUIRED`, resumed by Python (FR-PRO17).

`conformance/fixtures/a2a/runs/input-required/` holds a durable run of the reference whose A2A
tool asked once, recorded on the `lugos.hitl` desk and answered approved (ADR 0024, section 7).
Python loads the run record and the approval store into fresh stores, as a second process, and
resumes it through `resume_options` with a new connection whose transport replays the recorded
answers: its events, final record and requests must equal the reference's. The same record with a
carry lugos did not write ends the tool call `tool_failed` and sends nothing but the card request.
"""

import json

from lugos.a2a import connect_a2a
from lugos.core import (
    Budget,
    HttpRequest,
    JsonValue,
    RunRecord,
    define_agent,
    event_to_json,
    run_record_from_json,
    run_record_to_json,
)
from lugos.hitl import (
    DurableRuns,
    MemoryApprovalStore,
    ResumeReady,
    create_approvals,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock, sequential_ids

from ..support.server import as_object
from .test_exchanges import FIXTURES, Replay, as_list, headers_of, script_of, sent

CASE = FIXTURES / "runs" / "input-required"


def read(name: str) -> JsonValue:
    """Return the JSON value of the case's file `name`."""
    return json.loads((CASE / name).read_text("utf-8"))


class Resumed:
    """What the second process saw: its events as canonical lines, its record, its requests."""

    def __init__(
        self, lines: list[str], record: RunRecord | None, requests: list[HttpRequest]
    ) -> None:
        """Keep what was seen."""
        self.lines = lines
        self.record = record
        self.requests = requests


async def second_process(record: JsonValue, outgoing: JsonValue) -> Resumed:
    """Load `record` and the recorded approvals, then resume as the reference's second process."""
    setup = as_object(read("setup.json"))
    clock_setup = as_object(setup.get("clock"))
    now = clock_setup.get("now")
    clock = fixed_clock(now if isinstance(now, int) else 0)
    leases = as_object(setup.get("leases"))
    runs = memory_run_store(clock)
    loaded = run_record_from_json(record)
    await runs.create(loaded)
    store = MemoryApprovalStore.from_json(read("approvals.json"), clock)
    lease_ms = leases.get("ms")
    desk = create_approvals(
        store=store,
        clock=clock,
        runs=DurableRuns(
            store=runs,
            ids=sequential_ids(str(leases.get("second"))),
            lease_ms=lease_ms if isinstance(lease_ms, int) else 0,
        ),
    )
    ready = await desk.resume_options(loaded.run_id)
    if not isinstance(ready, ResumeReady):
        raise AssertionError(f"not ready: {ready!r}")
    connection_setup = as_object(setup.get("connection"))
    transport = Replay(as_list(outgoing))
    fixed = headers_of(connection_setup.get("headers"))
    connection = await connect_a2a(
        url=str(connection_setup.get("url")),
        transport=transport,
        headers=lambda: fixed,
        name=str(connection_setup.get("name")),
    )
    budget = as_object(setup.get("budget"))
    max_steps = budget.get("maxSteps")
    agent = define_agent(
        name=str(setup.get("agent")),
        model=fake_model(script_of(setup.get("script"))),
        tools=[connection.tool],
        budget=Budget(max_steps=max_steps if isinstance(max_steps, int) else 0),
        clock=fixed_clock(0),
        ids=sequential_ids(str(as_object(setup.get("ids")).get("second"))),
    )
    run = agent.run(resume=ready.resume, approvals=ready.approvals, durable=ready.durable)
    lines = [canonical(event_to_json(event)) async for event in run]
    return Resumed(lines, await runs.load(loaded.run_id), transport.requests)


class ResumeTest(OfflineAsyncTestCase):
    """Python resumes the reference's interrupted A2A run."""

    async def test_resumes_the_reference_run(self) -> None:
        """FR-PRO17: given the run the reference interrupted on an A2A INPUT_REQUIRED, the same
        record with a tampered carry, when Python resumes each, then the events, final record and
        outgoing requests equal the reference's, and the tampered carry gives tool_failed
        """
        outgoing = read("outgoing.json")
        resumed = await second_process(read("record.json"), outgoing)
        self.assertEqual(resumed.lines, (CASE / "expected.jsonl").read_text("utf-8").splitlines())
        self.assertIsNotNone(resumed.record)
        if resumed.record is not None:
            self.assertEqual(
                f"{canonical(run_record_to_json(resumed.record))}\n",
                (CASE / "final-record.json").read_text("utf-8"),
            )
        self.assertEqual(
            [sent(request) for request in resumed.requests],
            [as_object(exchange).get("request") for exchange in as_list(outgoing)],
        )

        tampered = as_object(read("tampered.json"))
        refused = await second_process(tampered.get("record"), tampered.get("outgoing"))
        self.assertEqual(
            refused.lines, [canonical(event) for event in as_list(tampered.get("expected"))]
        )
        self.assertIsNotNone(refused.record)
        if refused.record is not None:
            self.assertEqual(
                canonical(run_record_to_json(refused.record)),
                canonical(tampered.get("finalRecord")),
            )
        self.assertEqual(
            [sent(request) for request in refused.requests],
            [as_object(exchange).get("request") for exchange in as_list(tampered.get("outgoing"))],
        )
