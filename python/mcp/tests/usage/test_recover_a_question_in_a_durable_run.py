# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts
"""Task: keep a server's question across processes with lugos.hitl's desk and a run store, and
recover when a process dies while the answered tool call is in flight.

The README's server-questions section, items "requestState is sensitive" and "After a crash". A
process is killed here by a save that never answers: it never settles, like a dead process.
"""

import asyncio
import json
from collections.abc import Sequence
from typing import Literal, Never

from lugos.core import (
    Agent,
    Approved,
    Budget,
    Interrupted,
    JournalEntry,
    JsonValue,
    ModelStreamPart,
    Save,
    SavePort,
    Tool,
    approval_record_to_json,
    define_agent,
    run_state_to_json,
)
from lugos.hitl import (
    AnswerInput,
    DurableRuns,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.mcp import McpConnection, connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

from ..support.runs import call_turn, text_turn
from ..support.server import YES_NO, McpServer, Retry, form, input_required, text_result, tool

REQUEST_STATE = "request-state-canary-5f1c"
"""The server's opaque state: a short-lived credential, in a real server."""


class Clock:
    """A clock the test moves forward, as time passes between processes."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.at = now

    def now(self) -> int:
        """Return the time."""
        return self.at


class Dying:
    """A save port that dies at its settle save: that save never answers."""

    def __init__(self, inner: SavePort) -> None:
        """Pass every other save to `inner`."""
        self.inner = inner
        self.saved: list[str] = []
        self.killed = asyncio.Event()

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """Return the inner port's journal."""
        return self.inner.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Save, or die at the settle save."""
        self.saved.append(save.point)
        if save.point != "settle":
            return await self.inner.save(save)
        self.killed.set()
        await asyncio.Event().wait()
        return "lost"


class RecoverAQuestionInADurableRunTest(OfflineAsyncTestCase):
    """recover a server’s question in a durable run."""  # noqa: RUF002 (the reference's)

    async def test_recover(self) -> None:
        """FR-MCP10: given a durable run on the hitl desk whose external MCP tool asks once,
        approved, and a process killed after the retry’s begin, when a second process resumes
        it, then it ends interrupted with an unknown-outcome request, the server ran the tool
        twice, and only the run record holds the carry
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        ran = 0

        def deploy(_name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
            nonlocal ran
            ran += 1
            if retry.input_responses is None:
                ask = form("Deploy to production?", YES_NO)
                return input_required({"confirm": ask}, REQUEST_STATE)
            return text_result("deployed")

        server = McpServer("deployer", [tool("deploy", "Deploys.")], call=deploy)

        connections: list[McpConnection] = []

        async def connect() -> Sequence[Tool[Never]]:
            connections.append(await connect_mcp(url="http://deployer.test/mcp", transport=server))
            return connections[-1].tools

        clock = Clock(1_000)
        approvals = memory_approval_store()
        runs = memory_run_store(clock)
        desk = create_approvals(
            store=approvals,
            clock=clock,
            runs=DurableRuns(store=runs, ids=sequential_ids("lease-"), lease_ms=1_000),
        )

        # Each process defines the agent over the tools its own connection listed.
        def deployer(
            tools: Sequence[Tool[Never]], process: str, script: list[list[ModelStreamPart]]
        ) -> Agent:
            return define_agent(
                name="deployer",
                model=fake_model(script),
                tools=tools,
                budget=Budget(max_steps=4),
                clock=clock,
                ids=sequential_ids(f"{process}-"),
            )

        done = text_turn("Deployed.")

        # The first process: the untrusted tool is external; it asks, and the run interrupts.
        tools = await connect()
        self.assertEqual([(tool.name, tool.effect) for tool in tools], [("deploy", "external")])
        asking = deployer(tools, "p1", [call_turn(("deploy", {})), done])
        events = [event async for event in asking.run("Deploy.", durable=desk.durable_run())]
        asked = [event for event in events if isinstance(event, Interrupted)]
        (question,) = asked
        run_id = question.state.run_id
        carry = json.dumps(question.request.carry)
        self.assertIn(REQUEST_STATE, carry)

        # A person answers on the desk.
        await desk.record(asked, RecordOptions(assignees=[], ttl_ms=86_400_000, asker="alice"))
        request_id = question.request.request_id
        answered = await desk.answer(
            request_id, AnswerInput(actor="alice", answer=Approved(content={"ok": True}))
        )
        self.assertEqual(answered.kind, "ok")

        # The resumed process sends the retry, then dies before its settle save.
        resumed = await desk.resume_options(run_id)
        assert isinstance(resumed, ResumeReady) and resumed.durable is not None
        dying = Dying(resumed.durable)
        retrying = deployer(await connect(), "p2", [done])
        task = asyncio.ensure_future(
            retrying.run(resume=resumed.resume, approvals=resumed.approvals, durable=dying).result
        )
        await dying.killed.wait()
        task.cancel()
        self.assertEqual(dying.saved, ["begin", "settle"])

        # The carry is kept at rest in the run record's state, the only place that holds it.
        stranded = await runs.load(run_id)
        assert stranded is not None and stranded.lease is not None
        self.assertIn(REQUEST_STATE, json.dumps(run_state_to_json(stranded.state)))

        # Another process acts on resume_options once the dead process's lease has expired.
        clock.at = stranded.lease.expires_at
        recovered = await desk.resume_options(run_id)
        assert isinstance(recovered, ResumeReady)
        result = (
            await deployer(await connect(), "p3", [done])
            .run(resume=recovered.resume, approvals=recovered.approvals, durable=recovered.durable)
            .result
        )
        for connection in connections:
            await connection.close()

        # The outcome of the retry is unknown: the run asks a person, by the tool call's key.
        self.assertEqual(str(result.stop_reason), "interrupted")
        key = f"{run_id}:1:0"
        assert result.state is not None
        unknown = [request.outcome_unknown for request in result.state.approvals]
        self.assertEqual([None if u is None else u.key for u in unknown], [key])
        self.assertEqual(ran, 2)
        record = await runs.load(run_id)
        assert record is not None
        self.assertEqual([entry.key for entry in record.journal], [key])
        stored = await desk.get(request_id)
        assert stored is not None
        self.assertEqual(stored.status, "approved")
        self.assertNotIn(REQUEST_STATE, json.dumps(approval_record_to_json(stored)))
        self.assertNotIn(REQUEST_STATE, json.dumps(approvals.to_json()))
