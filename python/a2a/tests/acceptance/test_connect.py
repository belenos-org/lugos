# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/acceptance/connect.test.ts
"""The connection (ADR 0011, sections 6 and 7): FR-A2A2.

FR-A2A1 is a usage test (`tests/usage/test_connect_to_a_remote_agent.py`). Against the in-process
server and hand-written wire fixtures, through the recording test transport.
"""

from collections.abc import Mapping

import lugos.a2a
from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    LugosError,
    Tool,
    ToolResult,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.executor import TckExecutor
from ..support.runs import call_turn, scripted_agent, text_turn, tool_results_in
from ..support.server import (
    AGENT_URL,
    CARD_URL,
    Handler,
    JsonObject,
    a2a_server,
    agent_card,
    json_rpc_interface,
    respond,
)
from ..support.transport import SEND_MESSAGE, Recorded, TestTransport


def server_of(card: JsonObject, base: str = AGENT_URL) -> Handler:
    """Return the in-process server over `card`, served under `base`."""
    return a2a_server(card, TckExecutor(), base=base)


def card_body(body: JsonValue) -> Handler:
    """Return a hand-written wire fixture serving `body` as the card, whatever it is."""

    async def handle(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        del request, signal
        return respond(200, body)

    return handle


def without(field: str) -> JsonObject:
    """Return the card of `agent_card()` without `field`."""
    return {key: value for key, value in agent_card().items() if key != field}


def only(url: str) -> JsonObject:
    """Return a card whose only interface is the JSON-RPC one at `url`."""
    return agent_card({"supportedInterfaces": [json_rpc_interface(url)]})


async def call_once(
    test: OfflineAsyncTestCase, tool: Tool[JsonValue], message: str
) -> list[ToolResult]:
    """Run `tool` once with `message`; return the tool results the model received."""
    scripted = scripted_agent([tool], [call_turn(tool.name, message), text_turn("Done.")])
    result = await scripted.agent.run("Ask the remote agent.").result
    test.assertEqual(result.stop_reason, "end")
    return tool_results_in(scripted.model.requests, 1)


async def not_found(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
    """Answer 404."""
    del request, signal
    return respond(404, "Not Found", "text/plain")


async def moved(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
    """Answer a redirect to another origin."""
    del request, signal
    location = "https://elsewhere.test/.well-known/agent-card.json"
    return HttpResponse(status=307, headers={"location": location}, body=respond(307, None).body)


async def rejecting(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
    """Fail as a transport whose host does not resolve."""
    del request, signal
    raise OSError("getaddrinfo ENOTFOUND agent.test")


class ConnectTest(OfflineAsyncTestCase):
    """connect_a2a reads the card once and refuses what lugos cannot use."""

    async def test_refusals(self) -> None:
        """FR-A2A2: given cards whose only JSONRPC interface is on another origin
        (https://elsewhere.test), on http instead of https for an https URL, and on another
        port; the first with origins: [https://elsewhere.test]; cards with only an HTTP+JSON
        interface, with a JSONRPC interface at protocol version 0.3, answered with 404 or
        with a redirect (307) to another origin; cards not valid for lugos (ADR 0011,
        section 7): a JSON array, a card without name, a card without supportedInterfaces, a
        selected interface whose url is not absolute; a fetch that rejects; invalid options
        (url not absolute, no fetch, an origins entry that is not an origin, maxRounds: 0);
        headers returning A2A-Version and content-type; a connected tool whose headers
        callback returns a2a-version on its second read, when connectA2a is called, and with
        origins and the last connection a run calls the tool, then the three cross-origin
        cards reject with LugosConfigError naming the endpoint’s origin, and no request
        reaches it; with origins, the connection resolves and the tool call’s SendMessage
        goes to the listed origin; the unusable and invalid cards, the redirect and the
        rejecting fetch reject with LugosError code a2a_unavailable; every recorded request,
        the card’s and every SendMessage included, has redirect: error, and no request
        follows the redirect; the invalid options reject with LugosConfigError before any
        request; each reserved header makes connectA2a reject with LugosConfigError naming
        it, and the later read ends the tool call tool_failed with no SendMessage
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        recorded: list[Recorded] = []

        # The cross-origin endpoints: refused by name, before any request reaches them.
        cross_origin = [
            (AGENT_URL, only("https://elsewhere.test/a2a"), "https://elsewhere.test"),
            ("https://agent.test", only("http://agent.test/a2a"), "http://agent.test"),
            (AGENT_URL, only("http://agent.test:8080/a2a"), "http://agent.test:8080"),
        ]
        for url, card, origin in cross_origin:
            with self.subTest(origin):
                wire = TestTransport(server_of(card, url))
                with self.assertRaises(LugosConfigError) as refused:
                    await connect_a2a(url=url, transport=wire, name="weather")
                self.assertIn(origin, str(refused.exception))
                self.assertEqual(
                    [r.url for r in wire.requests], [f"{url}/.well-known/agent-card.json"]
                )
                recorded.extend(wire.requests)

        # The listed origin: the connection resolves and the message goes there.
        listed = TestTransport(server_of(only("https://elsewhere.test/a2a")))
        allowed = await connect_a2a(
            url=AGENT_URL, transport=listed, name="weather", origins=["https://elsewhere.test"]
        )
        [result] = await call_once(self, allowed.tool, "tck-complete-task weather")
        self.assertEqual(result.kind, "value")
        sent = [r.url for r in listed.requests if r.rpc_method == SEND_MESSAGE]
        self.assertEqual(sent, ["https://elsewhere.test/a2a"])
        recorded.extend(listed.requests)

        # Unusable and invalid cards, the redirect and a rejecting transport: a2a_unavailable.
        rest: JsonObject = {
            "url": f"{AGENT_URL}/rest",
            "protocolBinding": "HTTP+JSON",
            "protocolVersion": "1.0",
        }
        unusable: Mapping[str, Handler] = {
            "HTTP+JSON only": server_of(agent_card({"supportedInterfaces": [rest]})),
            "JSONRPC 0.3": server_of(
                agent_card({"supportedInterfaces": [json_rpc_interface(f"{AGENT_URL}/v03", "0.3")]})
            ),
            "404": not_found,
            "307": moved,
            "a JSON array": card_body([agent_card()]),
            "no name": card_body(without("name")),
            "no supportedInterfaces": card_body(without("supportedInterfaces")),
            "a relative url": card_body(
                agent_card({"supportedInterfaces": [json_rpc_interface("/a2a")]})
            ),
            "a rejecting transport": rejecting,
        }
        for label, handler in unusable.items():
            with self.subTest(label):
                wire = TestTransport(handler)
                with self.assertRaises(LugosError) as failed:
                    await connect_a2a(url=AGENT_URL, transport=wire, name="weather")
                self.assertNotIsInstance(failed.exception, LugosConfigError)
                self.assertEqual(failed.exception.code, "a2a_unavailable")
                # Nothing follows the redirect, nor any other card.
                self.assertEqual([(r.method, r.url) for r in wire.requests], [("GET", CARD_URL)])
                recorded.extend(wire.requests)

        # Invalid options: refused before any request. A caller without types passes no transport.
        quiet = TestTransport(server_of(agent_card()))
        untyped = getattr(lugos.a2a, "connect_a2a")  # noqa: B009 (no transport: not typable)
        invalid = [
            lambda: connect_a2a(url="agent.test", transport=quiet, name="weather"),
            lambda: untyped(url=AGENT_URL, transport=None, name="weather"),
            lambda: connect_a2a(
                url=AGENT_URL,
                transport=quiet,
                name="weather",
                origins=["https://elsewhere.test/a2a"],
            ),
            lambda: connect_a2a(url=AGENT_URL, transport=quiet, name="weather", max_rounds=0),
            lambda: untyped(url=AGENT_URL, transport=quiet, name="weather", max_rounds=2.5),
        ]
        for index, call in enumerate(invalid):
            with self.subTest(index), self.assertRaises(LugosConfigError):
                await call()
        self.assertEqual(quiet.requests, [])

        # Reserved headers: refused at connection, and at a later read during a tool call.
        for name in ("A2A-Version", "content-type"):
            with self.subTest(name):
                wire = TestTransport(server_of(agent_card()))

                def reserved(name: str = name) -> Mapping[str, str]:
                    return {name: "x"}

                with self.assertRaises(LugosConfigError) as refused:
                    await connect_a2a(
                        url=AGENT_URL, transport=wire, name="weather", headers=reserved
                    )
                self.assertIn(name, str(refused.exception))
                self.assertEqual(wire.requests, [])
        reads = [0]

        def later_headers() -> Mapping[str, str]:
            reads[0] += 1
            return {} if reads[0] == 1 else {"a2a-version": "0.3"}

        later = TestTransport(server_of(agent_card()))
        connection = await connect_a2a(
            url=AGENT_URL, transport=later, name="weather", headers=later_headers
        )
        [late] = await call_once(self, connection.tool, "tck-complete-task weather")
        self.assertEqual(late.kind, "error")
        output = late.output if isinstance(late.output, dict) else {}
        self.assertEqual(output.get("code"), "tool_failed")
        self.assertIn("a2a-version", str(output.get("message")))
        self.assertEqual([r.method for r in later.requests], ["GET"])
        recorded.extend(later.requests)

        # 3 cross-origin cards, the listed origin's card and message, 9 unusable cards, 1 later
        # card. An HttpTransport has no redirect mode: Python refuses any 3xx it receives
        # instead (D-50), and the 307 above was followed by nothing.
        self.assertEqual(len(recorded), 15)
