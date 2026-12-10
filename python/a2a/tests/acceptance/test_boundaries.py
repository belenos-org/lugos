# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The boundaries of the connection and of a tool call (FR-PRO16; ADR 0024, sections 4 and 9).

The reference's errors for unusable cards, origins, transports and headers, and Python's own
refusal of a redirect (D-50): the reference gives its `fetch` `redirect: 'error'`, which an
`HttpTransport` has no counterpart for, so Python refuses any 3xx status it receives.
"""

import inspect
from collections.abc import AsyncIterator

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortController,
    AbortSignal,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    LugosError,
    ToolContext,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.executor import TckExecutor
from ..support.runs import call_turn, scripted_agent, text_turn, tool_results_in
from ..support.server import (
    AGENT_URL,
    CARD_URL,
    RPC_URL,
    JsonObject,
    a2a_server,
    agent_card,
    json_rpc_interface,
    respond,
)
from ..support.transport import TestTransport


async def unreachable(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
    """Fail as a host that does not resolve."""
    del request, signal
    raise OSError("[Errno -2] Name or service not known: agent.test")


async def redirecting(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
    """Answer every request with a redirect to another origin."""
    del signal
    response = respond(307, None)
    target = request.url.replace(AGENT_URL, "https://elsewhere.test")
    return HttpResponse(status=307, headers={"location": target}, body=response.body)


class BoundariesTest(OfflineAsyncTestCase):
    """What connect_a2a and a tool call refuse, and how."""

    async def test_refusals(self) -> None:
        """FR-PRO16: given a card without a JSON-RPC interface, with protocol version 2.0, with an
        endpoint on an unlisted origin; an unreachable agent; a 3xx answer to the card and to
        SendMessage; headers() returning Content-Type; an aborted signal, when connect_a2a and a
        tool call run, then a2a_unavailable or LugosConfigError as the reference;
        a2a_unavailable; a2a_unavailable then a failed tool result (D-50); LugosConfigError; no
        request sent
        """
        rest: JsonObject = {
            "url": f"{AGENT_URL}/rest",
            "protocolBinding": "HTTP+JSON",
            "protocolVersion": "1.0",
        }
        unavailable = {
            "no JSON-RPC interface": a2a_server(
                agent_card({"supportedInterfaces": [rest]}), TckExecutor()
            ),
            "protocol version 2.0": a2a_server(
                agent_card({"supportedInterfaces": [json_rpc_interface(RPC_URL, "2.0")]}),
                TckExecutor(),
            ),
            "unreachable": unreachable,
            "a 307 to the card": redirecting,
        }
        for label, handler in unavailable.items():
            with self.subTest(label):
                wire = TestTransport(handler)
                with self.assertRaises(LugosError) as raised:
                    await connect_a2a(url=AGENT_URL, transport=wire, name="weather")
                self.assertEqual(raised.exception.code, "a2a_unavailable")
                self.assertNotIsInstance(raised.exception, LugosConfigError)
                self.assertEqual([(r.method, r.url) for r in wire.requests], [("GET", CARD_URL)])

        elsewhere = TestTransport(
            a2a_server(
                agent_card(
                    {"supportedInterfaces": [json_rpc_interface("http://elsewhere.test/a2a")]}
                ),
                TckExecutor(),
            )
        )
        with self.assertRaises(LugosConfigError) as origin:
            await connect_a2a(url=AGENT_URL, transport=elsewhere, name="weather")
        self.assertIn("http://elsewhere.test", str(origin.exception))
        self.assertEqual([r.url for r in elsewhere.requests], [CARD_URL])

        # A redirect answering SendMessage: a failed tool result, and nothing follows it.
        card = a2a_server(agent_card(), TckExecutor())

        async def moved(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
            return await (card if request.method == "GET" else redirecting)(request, signal)

        wire = TestTransport(moved)
        connection = await connect_a2a(url=AGENT_URL, transport=wire, name="weather")
        scripted = scripted_agent(
            [connection.tool], [call_turn("weather", "tck-complete-task"), text_turn("Done.")]
        )
        result = await scripted.agent.run("Ask the remote agent.").result
        self.assertEqual(result.stop_reason, "end")
        [failed] = tool_results_in(scripted.model.requests, 1)
        self.assertEqual(failed.kind, "error")
        self.assertIsInstance(failed.output, dict)
        if isinstance(failed.output, dict):
            self.assertEqual(failed.output.get("code"), "tool_failed")
            self.assertIn("307", str(failed.output.get("message")))
        self.assertEqual(
            [(r.method, r.url) for r in wire.requests], [("GET", CARD_URL), ("POST", RPC_URL)]
        )

        # A reserved header: refused before any request.
        for name in ("Content-Type", "content-type", "A2A-Version"):
            with self.subTest(name):
                quiet = TestTransport(card)
                with self.assertRaises(LugosConfigError) as reserved:
                    await connect_a2a(
                        url=AGENT_URL,
                        transport=quiet,
                        name="weather",
                        headers=lambda name=name: {name: "x"},
                    )
                self.assertIn(name, str(reserved.exception))
                self.assertEqual(quiet.requests, [])

        # An aborted signal: execute raises its reason and sends nothing.
        sending = TestTransport(card)
        tool = (await connect_a2a(url=AGENT_URL, transport=sending, name="weather")).tool
        controller = AbortController()
        reason = RuntimeError("already stopped")
        controller.abort(reason)
        ctx = ToolContext(
            context=None,
            signal=controller.signal,
            step=1,
            call_id="call-1",
            idempotency_key="run-1:1:0",
        )
        with self.assertRaises(RuntimeError) as stopped:
            outcome = tool.execute({"message": "tck-complete-task"}, ctx)
            if inspect.isawaitable(outcome):
                await outcome
        self.assertIs(stopped.exception, reason)
        self.assertEqual([r.method for r in sending.requests], ["GET"])

    async def test_closed_redirect_and_exact_ids(self) -> None:
        """Given a 3xx answer whose body was never read, and SendMessage answers whose JSON-RPC
        id is true, the string "1" or 1.0 for the request 1, when a tool call runs, then the
        redirect's body is closed, and true and "1" are a mismatch the SDK's strict comparison
        refuses (tool_failed) while 1.0, the number 1 in JSON, is the answer
        """

        async def unread() -> AsyncIterator[bytes]:
            yield b"never read"

        body = unread()

        async def moved(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
            del request, signal
            return HttpResponse(
                status=307, headers={"location": "https://elsewhere.test"}, body=body
            )

        with self.assertRaises(LugosError):
            await connect_a2a(url=AGENT_URL, transport=TestTransport(moved), name="weather")
        # A closed generator has no frame left, even one that never started.
        self.assertIsNone(getattr(body, "ag_frame"))  # noqa: B009 (not on the declared type)

        card = a2a_server(agent_card(), TckExecutor())
        outputs: list[JsonValue] = []
        for id in (True, "1", 1.0):

            async def answer(
                request: HttpRequest, signal: AbortSignal, id: JsonValue = id
            ) -> HttpResponse:
                if request.method == "GET":
                    return await card(request, signal)
                message: JsonValue = {
                    "messageId": "m-1",
                    "role": "ROLE_AGENT",
                    "parts": [{"text": "Sunny."}],
                }
                reply: JsonValue = {"jsonrpc": "2.0", "id": id, "result": {"message": message}}
                return respond(200, reply)

            connection = await connect_a2a(
                url=AGENT_URL, transport=TestTransport(answer), name="weather"
            )
            scripted = scripted_agent(
                [connection.tool], [call_turn("weather", "Weather?"), text_turn("Done.")]
            )
            await scripted.agent.run("Ask the remote agent.").result
            [result] = tool_results_in(scripted.model.requests, 1)
            outputs.append(result.output)
        mismatch = "JSON-RPC response ID mismatch for method SendMessage. Expected 1, got"
        self.assertEqual(
            [
                output.get("message") if isinstance(output, dict) else output
                for output in outputs[:2]
            ],
            [
                f"the remote agent weather: Error: {mismatch} true.",
                f"the remote agent weather: Error: {mismatch} 1.",
            ],
        )
        self.assertEqual(outputs[2], {"text": "Sunny."})
