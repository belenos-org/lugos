# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/acceptance/execute.test.ts
"""A tool call is one blocking `SendMessage` (ADR 0011, section 8): FR-A2A3 to FR-A2A5.

Against the in-process server and hand-written wire fixtures.
"""

import asyncio
import inspect
from collections.abc import Sequence
from dataclasses import dataclass

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortController,
    AbortSignal,
    Approved,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    ModelStreamPart,
    RunResult,
    Tool,
    ToolCall,
    ToolContext,
    ToolResult,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.executor import COMPLETE_DATA, COMPLETE_TEXT, STATUS_TEXT, TckExecutor
from ..support.runs import call_turn, keyed, scripted_agent, text_turn, tool_results_in
from ..support.server import (
    AGENT_URL,
    CARD_URL,
    RPC_URL,
    Handler,
    JsonObject,
    a2a_server,
    agent_card,
    respond,
)
from ..support.transport import SEND_MESSAGE, TestTransport
from ..support.wire import wire_fixture

HEADERS = {"Authorization": "Bearer test-token"}


@dataclass(frozen=True, slots=True, kw_only=True)
class Connected:
    """A connection's tool and its transport."""

    wire: TestTransport
    tool: Tool[JsonValue]


async def connect(handler: Handler) -> Connected:
    """Connect to `handler` with the test headers."""
    wire = TestTransport(handler)
    connection = await connect_a2a(
        url=AGENT_URL, transport=wire, headers=lambda: HEADERS, name="weather"
    )
    return Connected(wire=wire, tool=connection.tool)


@dataclass(frozen=True, slots=True, kw_only=True)
class Ran:
    """One run: its result, the tool results of the model's second request, the requests."""

    result: RunResult
    results: list[ToolResult]
    requests: int


async def run_once(tool: Tool[JsonValue], turn: Sequence[ModelStreamPart]) -> Ran:
    """Run a model that calls `tool` with `turn`, then ends; what the model received."""
    scripted = scripted_agent([tool], [turn, text_turn("Done.")])
    result = await scripted.agent.run("Ask the remote agent.").result
    requests = scripted.model.requests
    return Ran(result=result, results=tool_results_in(requests, 1), requests=len(requests))


def value(output: JsonValue) -> list[ToolResult]:
    """Return the one value the model receives."""
    return [ToolResult(call_id="call-1", name="weather", kind="value", output=output)]


def replying(reply: JsonObject) -> Handler:
    """Return a hand-written wire fixture: `reply` as the result of the first `SendMessage`."""
    return wire_fixture(AGENT_URL, agent_card(), [{"jsonrpc": "2.0", "id": 0} | reply])


def code_of(result: ToolResult) -> JsonValue:
    """Return the code of a tool result's error output."""
    return result.output.get("code") if isinstance(result.output, dict) else None


def context(signal: AbortSignal) -> ToolContext:
    """Return what execute gets when called outside a run."""
    return ToolContext(
        context=None, signal=signal, step=1, call_id="call-1", idempotency_key="run-1:1:0"
    )


async def execute(tool: Tool[JsonValue], input: JsonValue, ctx: ToolContext) -> object:
    """Call `tool`'s execute and await its outcome."""
    outcome = tool.execute(input, ctx)
    return await outcome if inspect.isawaitable(outcome) else outcome


class ExecuteTest(OfflineAsyncTestCase):
    """A tool call is one blocking SendMessage."""

    def failure(self, results: list[ToolResult]) -> str:
        """Return the message of the one tool result, which must be a tool_failed error."""
        self.assertEqual(len(results), 1)
        [result] = results
        self.assertEqual(result.kind, "error")
        output = result.output if isinstance(result.output, dict) else {}
        self.assertEqual(output.get("code"), "tool_failed")
        message = output.get("message")
        return message if isinstance(message, str) else ""

    async def test_completed(self) -> None:
        """FR-A2A3: given the connected tool and a script calling it with { message:
        tck-complete-task weather }, on a server whose executor completes the task with a
        text artifact and a data artifact, when the run executes it, then the run ends end;
        the model’s next request holds the value { text, data, taskId, contextId } with the
        artifact’s text, the data part’s value and the task’s ids as the server recorded
        them; the one SendMessage request is a POST to the interface URL with method
        SendMessage, A2A-Version: 1.0, the headers values, and a message with role
        ROLE_USER, one part { text: tck-complete-task weather }, messageId
        <idempotencyKey>:0, no taskId or contextId, and configuration.returnImmediately
        absent or false
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        server = TckExecutor()
        connected = await connect(a2a_server(agent_card(), server))
        keys: list[str] = []
        ran = await run_once(
            keyed(connected.tool, keys), call_turn("weather", "tck-complete-task weather")
        )

        self.assertEqual(ran.result.stop_reason, "end")
        self.assertEqual(len(server.seen), 1)
        [seen] = server.seen
        self.assertEqual(
            ran.results,
            value(
                {
                    "text": COMPLETE_TEXT,
                    "data": [COMPLETE_DATA],
                    "taskId": seen.task_id,
                    "contextId": seen.context_id,
                }
            ),
        )
        sent = connected.wire.posts()
        self.assertEqual(len(sent), 1)
        [send] = sent
        self.assertEqual(send.url, RPC_URL)
        self.assertEqual(send.rpc_method, SEND_MESSAGE)
        self.assertEqual(send.header("A2A-Version"), "1.0")
        self.assertEqual(send.header("Authorization"), HEADERS["Authorization"])
        [key] = keys
        self.assertEqual(
            send.params.get("message"),
            {
                "role": "ROLE_USER",
                "parts": [{"text": "tck-complete-task weather"}],
                "messageId": f"{key}:0",
            },
        )
        self.assertEqual(seen.message_id, f"{key}:0")
        configuration = send.params.get("configuration")
        immediately = (
            configuration.get("returnImmediately") if isinstance(configuration, dict) else None
        )
        self.assertIn(immediately, [None, False])

    async def test_failures(self) -> None:
        """FR-A2A4: given scripts calling the tool with: tck-message-response (a direct
        message with a text and a data part); tck-reject-task, tck-fail-task, an executor
        that throws, tck-cancel-task and tck-auth-required, each with a status message; a
        hand-written server answering a blocking SendMessage with a task in
        TASK_STATE_WORKING; a server answering a JSON-RPC error; a 500 with a text body;
        inputs { message: 3 } and {}, when the runs execute them, then the direct message is
        a value { text, data } with no taskId; each failing state, the thrown executor (a
        FAILED task) and AUTH_REQUIRED give a tool_failed error naming the state and holding
        the status text; WORKING gives a tool_failed error holding the taskId, and no other
        request follows; the JSON-RPC error gives a tool_failed error naming the error; the
        500 gives a tool_failed error; the invalid inputs give input_invalid errors and send
        no request; every run continues to its next step; nothing throws
        """
        connected = await connect(a2a_server(agent_card(), TckExecutor()))

        async def ran(message: JsonValue) -> list[ToolResult]:
            once = await run_once(connected.tool, call_turn("weather", message))
            self.assertEqual(once.result.stop_reason, "end", message)
            self.assertEqual(once.requests, 2)
            return once.results

        self.assertEqual(
            await ran("tck-message-response"),
            value({"text": COMPLETE_TEXT, "data": [COMPLETE_DATA]}),
        )
        failing = [
            ("tck-reject-task", "TASK_STATE_REJECTED"),
            ("tck-fail-task", "TASK_STATE_FAILED"),
            ("tck-cancel-task", "TASK_STATE_CANCELED"),
            ("tck-auth-required", "TASK_STATE_AUTH_REQUIRED"),
        ]
        for behaviour, state in failing:
            message = self.failure(await ran(f"{behaviour} weather"))
            self.assertIn(state, message)
            self.assertIn(STATUS_TEXT[behaviour], message)
        self.assertIn("TASK_STATE_FAILED", self.failure(await ran("tck-throw")))

        before = len(connected.wire.requests)
        [invalid] = await ran(3)
        self.assertEqual((invalid.kind, code_of(invalid)), ("error", "input_invalid"))
        empty: list[ModelStreamPart] = [
            ToolCall(call_id="call-1", name="weather", input="{}"),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ]
        once = await run_once(connected.tool, empty)
        self.assertEqual(once.result.stop_reason, "end")
        [nothing] = once.results
        self.assertEqual((nothing.kind, code_of(nothing)), ("error", "input_invalid"))
        self.assertEqual(len(connected.wire.requests), before)

        # Hand-written wire fixtures: what the server will not answer.
        task: JsonObject = {
            "id": "task-w",
            "contextId": "ctx-w",
            "status": {"state": "TASK_STATE_WORKING"},
        }
        working = await connect(replying({"result": {"task": task}}))
        stuck = await run_once(working.tool, call_turn("weather", "tck-wait"))
        self.assertEqual(stuck.result.stop_reason, "end")
        self.assertIn("task-w", self.failure(stuck.results))
        self.assertEqual(
            [(r.method, r.url) for r in working.wire.requests],
            [("GET", CARD_URL), ("POST", RPC_URL)],
        )

        errored = await connect(
            replying({"error": {"code": -32001, "message": "Task not found: task-0"}})
        )
        not_found = await run_once(errored.tool, call_turn("weather", "tck-complete-task"))
        self.assertEqual(not_found.result.stop_reason, "end")
        self.assertIn("TaskNotFoundError", self.failure(not_found.results))

        card = a2a_server(agent_card(), TckExecutor())

        async def broken_server(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
            if request.method == "GET":
                return await card(request, signal)
            return respond(500, "upstream exploded", "text/plain")

        broken = await connect(broken_server)
        crashed = await run_once(broken.tool, call_turn("weather", "tck-complete-task"))
        self.assertEqual(crashed.result.stop_reason, "end")
        self.assertIn("500", self.failure(crashed.results))

    async def test_aborts(self) -> None:
        """FR-A2A5: given a tool call in flight on tck-wait (the executor waits; the test
        fetch honours the Request’s signal) when the run’s signal aborts; the same during a
        resumed round, the taskId known; connection.tool.execute called directly with valid
        input and a ctx.signal already aborted, when the runs are aborted; execute runs,
        then the SendMessage request’s signal is aborted and the run ends aborted; no
        CancelTask or other request follows in either case; the direct execute rejects with
        exactly the signal’s reason and sends no SendMessage
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        server = TckExecutor()
        connected = await connect(a2a_server(agent_card(), server))
        scripted = scripted_agent(
            [connected.tool], [call_turn("weather", "tck-wait"), text_turn("Done.")]
        )
        controller = AbortController()
        waiting = server.waiting()
        in_flight = scripted.agent.run("Ask the remote agent.", signal=controller.signal).result
        await asyncio.wait({waiting, in_flight}, return_when=asyncio.FIRST_COMPLETED)
        controller.abort(RuntimeError("the caller stops"))
        self.assertEqual((await in_flight).stop_reason, "aborted")
        self.assertEqual([r.method for r in connected.wire.requests], ["GET", "POST"])
        self.assertTrue(connected.wire.requests[1].signal.aborted)

        # A resumed round: the follow-up hangs until the run's signal aborts it.
        resumed_server = TckExecutor()
        inner = a2a_server(agent_card(), resumed_server)
        posts = [0]
        hung: asyncio.Future[None] = asyncio.get_running_loop().create_future()

        async def hanging(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
            if request.method == "POST":
                posts[0] += 1
            if request.method != "POST" or posts[0] == 1:
                return await inner(request, signal)
            hung.set_result(None)
            await asyncio.Event().wait()
            raise AssertionError("unreachable")

        resumed = await connect(hanging)
        asking = scripted_agent(
            [resumed.tool], [call_turn("weather", "tck-input-required weather"), text_turn("Done.")]
        )
        asked = await asking.agent.run("Ask the remote agent.").result
        self.assertEqual(asked.stop_reason, "interrupted")
        if asked.state is None:
            self.fail("no state")
        stop = AbortController()
        approvals = {
            request.request_id: Approved(content={"reply": "Paris"})
            for request in asked.state.approvals
        }
        again = asking.agent.run(resume=asked.state, approvals=approvals, signal=stop.signal).result
        await asyncio.wait({hung, again}, return_when=asyncio.FIRST_COMPLETED)
        stop.abort(RuntimeError("the caller stops again"))
        self.assertEqual((await again).stop_reason, "aborted")
        posted = resumed.wire.posts()
        self.assertEqual([r.rpc_method for r in posted], [SEND_MESSAGE, SEND_MESSAGE])
        follow_up = posted[1].params.get("message")
        self.assertEqual(
            follow_up.get("taskId") if isinstance(follow_up, dict) else None,
            resumed_server.seen[0].task_id,
        )
        self.assertTrue(posted[1].signal.aborted)
        self.assertEqual(resumed.wire.refused, [])
        self.assertEqual(connected.wire.refused, [])

        direct = AbortController()
        reason = RuntimeError("already stopped")
        direct.abort(reason)
        before = len(connected.wire.requests)
        with self.assertRaises(RuntimeError) as stopped:
            await execute(connected.tool, {"message": "tck-complete-task"}, context(direct.signal))
        self.assertIs(stopped.exception, reason)
        self.assertEqual(len(connected.wire.requests), before)
