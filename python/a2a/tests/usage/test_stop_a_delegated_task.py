# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/stop-a-delegated-task.test.ts
"""Task: stop waiting for a remote agent.

Guide: docs/guides/a2a.md, "Failure cases" (`aborted`). The run's signal aborts the blocking
request in flight and the run ends `aborted`, whether it is the first message or the reply to a
question. No `CancelTask` is sent: the remote task may keep running. The same holds when your own
code calls the tool's `execute`.
"""

import asyncio
import inspect
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: JsonValue = {
    "name": "research",
    "supportedInterfaces": [
        {"url": "http://research.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
    ],
}


async def body_of(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def json_response(value: JsonValue) -> HttpResponse:
    """Return `value` as a JSON response."""
    headers = {"content-type": "application/json"}
    return HttpResponse(status=200, headers=headers, body=body_of(json.dumps(value).encode()))


def member(value: JsonValue, key: str) -> JsonValue:
    """Return `value[key]` when `value` is an object holding it, else None."""
    return value.get(key) if isinstance(value, dict) else None


@dataclass(frozen=True, slots=True, kw_only=True)
class Received:
    """One request the remote agent received, with the signal it was sent with."""

    method: str
    signal: AbortSignal


class SlowAgent:
    """A slow remote agent.

    It answers the first `asks` messages with a question on task `task-1`, then never answers
    again, giving up only when the request's signal aborts. `arrived` is set when a message
    reaches it that it will not answer.
    """

    def __init__(self, asks: int = 0) -> None:
        """Ask `asks` times before going silent."""
        self.asks = asks
        self.requests: list[Received] = []
        self.bodies: list[tuple[str, JsonValue]] = []
        self.arrived = asyncio.Event()

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, then answer it, ask, or wait for the signal."""
        self.requests.append(Received(method=request.method, signal=signal))
        if request.method == "GET":
            return json_response(CARD)
        body: JsonValue = json.loads(request.body)
        params = member(body, "params")
        self.bodies.append((str(member(body, "method")), member(params, "message")))
        if len(self.bodies) <= self.asks:
            status: JsonValue = {
                "state": "TASK_STATE_INPUT_REQUIRED",
                "message": {
                    "messageId": "q",
                    "role": "ROLE_AGENT",
                    "parts": [{"text": "Which topic?"}],
                },
            }
            task: JsonValue = {"id": "task-1", "contextId": "context-1", "status": status}
            result: JsonValue = {"task": task}
            return json_response({"jsonrpc": "2.0", "id": member(body, "id"), "result": result})
        self.arrived.set()
        await signal.wait()
        signal.throw_if_aborted()
        raise AssertionError("unreachable")


async def settled(outcome: object) -> object:
    """Return how `outcome` settles within a second: its value, its error, or `still pending`."""

    async def value() -> object:
        try:
            return await outcome if inspect.isawaitable(outcome) else outcome
        except Exception as error:
            return error

    try:
        return await asyncio.wait_for(value(), timeout=1)
    except TimeoutError:
        return "still pending"


def assistant(tool: Tool[JsonValue]) -> Agent:
    """Return an assistant whose model calls `tool` once."""
    return define_agent(
        name="assistant",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="research", input='{"message":"Dig."}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=2),
    )


def context_with(signal: AbortSignal) -> ToolContext:
    """Return what a tool's `execute` gets when your own code calls it outside a run."""
    return ToolContext(
        context=None, signal=signal, step=1, call_id="c1", idempotency_key="my-run:1:0"
    )


def stop_reason(outcome: object) -> object:
    """Return the stop reason of a run result, or the outcome itself."""
    return getattr(outcome, "stop_reason", outcome)


class StopADelegatedTaskTest(OfflineAsyncTestCase):
    """stop a delegated task."""

    async def test_stop(self) -> None:
        """given a remote agent that has not answered yet, when the run’s signal aborts
        during the first message or during the person’s reply to a remote question, or your
        own code aborts execute, then the request in flight is aborted, the run ends
        aborted, execute rejects with exactly the signal’s reason (Regression: M7 judge,
        F2), and no CancelTask or other request is sent
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        remote = SlowAgent()
        connection = await connect_a2a(url="http://research.test", transport=remote)
        controller = AbortController()
        # A run starts when you read its result or its events.
        finished = asyncio.ensure_future(
            assistant(connection.tool).run("Research this.", signal=controller.signal).result
        )
        await remote.arrived.wait()
        controller.abort(RuntimeError("the user left"))

        self.assertEqual(stop_reason(await settled(finished)), "aborted")
        self.assertEqual([request.method for request in remote.requests], ["GET", "POST"])
        self.assertTrue(remote.requests[1].signal.aborted)

        # The same while the person's reply to a remote question is in flight.
        asking = SlowAgent(1)
        asked_connection = await connect_a2a(url="http://research.test", transport=asking)
        agent = assistant(asked_connection.tool)
        asked = await agent.run("Research this.").result
        if asked.state is None:
            raise AssertionError("an interrupted run carries its state")
        [question] = asked.state.approvals
        stop = AbortController()
        resumed = asyncio.ensure_future(
            agent.run(
                resume=asked.state,
                approvals={question.request_id: Approved(content={"reply": "Rivers"})},
                signal=stop.signal,
            ).result
        )
        await asking.arrived.wait()
        stop.abort(RuntimeError("the user left"))
        self.assertEqual(stop_reason(await settled(resumed)), "aborted")
        self.assertEqual([method for method, _ in asking.bodies], ["SendMessage", "SendMessage"])
        follow_up = asking.bodies[1][1]
        self.assertEqual(follow_up.get("taskId") if isinstance(follow_up, dict) else None, "task-1")
        self.assertTrue(asking.requests[-1].signal.aborted)

        # Regression: M7 judge, F2. Your own code calling execute gets a rejection with the
        # signal's reason: a tool_failed value would let a durable journal record a failure, not
        # an abort.
        direct = SlowAgent()
        own = await connect_a2a(url="http://research.test", transport=direct)
        in_flight = AbortController()
        reason = RuntimeError("stopped in flight")
        pending = asyncio.ensure_future(
            settled(own.tool.execute({"message": "Dig."}, context_with(in_flight.signal)))
        )
        await direct.arrived.wait()
        in_flight.abort(reason)
        self.assertIs(await pending, reason)
        self.assertEqual(len([r for r in direct.requests if r.method == "POST"]), 1)

        # A signal aborted before execute runs: nothing is sent.
        before = len(direct.requests)
        already = AbortController()
        earlier = RuntimeError("already stopped")
        already.abort(earlier)
        outcome = await settled(own.tool.execute({"message": "Dig."}, context_with(already.signal)))
        self.assertIs(outcome, earlier)
        self.assertEqual(len(direct.requests), before)
