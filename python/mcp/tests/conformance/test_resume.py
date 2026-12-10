# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PRO17, the MCP case: a run the reference interrupted on `input_required`, resumed.

`conformance/fixtures/mcp/runs/input-required` holds a durable run the reference ran on the
lugos.hitl desk until the server asked, recorded and approved (`record.json`, `approvals.json`),
then what the reference's second process did with it: the exchanges with the server
(`outgoing.json`), the events (`expected.jsonl`) and the final record. Python's second process
loads the record into a fresh run store and the approvals into a fresh approval store, resumes
through `resume_options` and replays the server's answers; `tampered.json` is the same record with
a carry lugos did not write.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Never

from lugos.core import (
    JsonValue,
    RunRecord,
    Tool,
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
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase, canonical, deny_network, fixed_clock, sequential_ids

from ..support.exchanges import FIXTURES, Replay, read_fixture, requests_of
from ..support.runs import scripted_agent, turns_of

CASE = FIXTURES / "runs" / "input-required"


@dataclass(frozen=True, slots=True)
class Resumed:
    """What Python's second process saw: its events, the final record and the requests sent."""

    events: list[str]
    final: str
    sent: list[JsonValue]


def canonical_lines(text: str) -> list[str]:
    """Return each JSON line of `text`, canonical."""
    return [canonical(json.loads(line)) for line in text.splitlines() if line]


async def resume(record: RunRecord, exchanges: JsonValue) -> Resumed:
    """Resume `record` as the reference's second process did, replaying `exchanges`."""
    setup = read_fixture(CASE / "setup.json")
    clock, leases, connection = setup["clock"], setup["leases"], setup["connection"]
    assert isinstance(clock, dict) and isinstance(leases, dict) and isinstance(connection, dict)
    now, agent_time = clock["now"], clock["agent"]
    assert isinstance(now, int) and isinstance(agent_time, int)
    desk_clock = fixed_clock(now)
    runs = memory_run_store(desk_clock)
    await runs.create(record)
    store = MemoryApprovalStore.from_json(
        json.loads((CASE / "approvals.json").read_text(encoding="utf-8")), desk_clock
    )
    lease_ms = leases["ms"]
    assert isinstance(lease_ms, int)
    desk = create_approvals(
        store=store,
        clock=desk_clock,
        runs=DurableRuns(store=runs, ids=sequential_ids(str(leases["second"])), lease_ms=lease_ms),
    )
    ready = await desk.resume_options(record.run_id)
    assert isinstance(ready, ResumeReady), ready
    replay = Replay(exchanges)
    mcp = await connect_mcp(
        url=str(connection["url"]), transport=replay, ids=sequential_ids(str(connection["ids"]))
    )
    tools: Sequence[Tool[Never]] = mcp.tools
    ids, budget = setup["ids"], setup["budget"]
    assert isinstance(ids, dict) and isinstance(budget, dict)
    max_steps = budget["maxSteps"]
    assert isinstance(max_steps, int)
    agent, _ = scripted_agent(
        tools,
        turns_of(setup["script"]),
        ids=str(ids["second"]),
        name=str(setup["agent"]),
        max_steps=max_steps,
    )
    events = [
        canonical(event_to_json(event))
        async for event in agent.run(
            resume=ready.resume, approvals=ready.approvals, durable=ready.durable
        )
    ]
    await mcp.close()
    final = await runs.load(record.run_id)
    assert final is not None
    return Resumed(events, canonical(run_record_to_json(final)), replay.sent)


class ResumeTest(OfflineAsyncTestCase):
    """The reference's interrupted MCP run, resumed in Python."""

    async def test_resume(self) -> None:
        """FR-PRO17: given the run the reference interrupted on an MCP input_required, then the
        same record with a tampered carry, when Python resumes each, then the events, final
        record and outgoing requests equal the reference's (requestState byte-equal, carry
        canonical-equal) and the tampered carry gives tool_failed
        """
        record = run_record_from_json(read_fixture(CASE / "record.json"))
        outgoing = json.loads((CASE / "outgoing.json").read_text(encoding="utf-8"))
        denial = deny_network()
        try:
            resumed = await resume(record, outgoing)
        finally:
            denial.restore()
        self.assertEqual(resumed.sent, requests_of(outgoing))
        self.assertEqual(
            resumed.events, canonical_lines((CASE / "expected.jsonl").read_text(encoding="utf-8"))
        )
        self.assertEqual(resumed.final, canonical(read_fixture(CASE / "final-record.json")))
        self.assertEqual(denial.attempts, ())
        # The retry sends the server's requestState back byte for byte.
        state = record.state.approvals[0].carry
        assert isinstance(state, dict)
        retry = json.loads(str(outgoing[-1]["request"]["body"]))
        self.assertEqual(retry["params"]["requestState"], state["requestState"])

        tampered = read_fixture(CASE / "tampered.json")
        refused = await resume(run_record_from_json(tampered["record"]), tampered["outgoing"])
        self.assertEqual(refused.sent, requests_of(tampered["outgoing"]))
        expected = tampered["expected"]
        assert isinstance(expected, list)
        self.assertEqual(refused.events, [canonical(event) for event in expected])
        self.assertEqual(refused.final, canonical(tampered["finalRecord"]))
        self.assertIn('"code":"tool_failed"', refused.events[1])
