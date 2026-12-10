# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/conformance/versions.test.ts
"""FR-ACF3: the TCK client requirements and ACTS CLIENT-CAP-001, against the in-process server.

VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 (ADR 0011, section 11): the version header, a
patch version that must not affect negotiation, the selected interface's tenant, and no JSON-RPC
method but `SendMessage`, over runs that complete, ask and resume, abort and fail.
"""

import asyncio
from dataclasses import dataclass

from lugos.a2a import connect_a2a
from lugos.core import AbortController, AbortSignal, RunHandle, RunResult
from lugos.testing import OfflineAsyncTestCase

from ..support.executor import TckExecutor
from ..support.runs import Done, call_turn, scripted_agent, text_turn, until_done
from ..support.server import (
    AGENT_URL,
    CARD_URL,
    RPC_URL,
    JsonObject,
    a2a_server,
    agent_card,
    json_rpc_interface,
)
from ..support.transport import SEND_MESSAGE, TestTransport


def card(version: str, extra: JsonObject | None = None) -> JsonObject:
    """Return a card whose only usable interface is `RPC_URL` at `version`.

    It comes after an HTTP+JSON interface and a JSON-RPC 0.3 one that lugos must not select;
    `extra` adds fields to the usable interface.
    """
    return agent_card(
        {
            "supportedInterfaces": [
                {
                    "url": f"{AGENT_URL}/rest",
                    "protocolBinding": "HTTP+JSON",
                    "protocolVersion": "1.0",
                },
                json_rpc_interface(f"{AGENT_URL}/v03", "0.3"),
                json_rpc_interface(RPC_URL, version, extra),
            ]
        }
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Flows:
    """The four flows over one server."""

    wire: TestTransport
    completed: RunResult
    resumed: Done
    aborted: RunResult
    failed: RunResult


async def flows(served: JsonObject, handler: JsonObject) -> Flows:
    """Connect to a server serving `served`, its handler built on `handler`; run four flows."""
    test = TckExecutor()
    wire = TestTransport(a2a_server(served, test, handler_card=handler))
    connection = await connect_a2a(url=AGENT_URL, transport=wire, name="weather")

    def run(message: str, signal: AbortSignal | None = None) -> RunHandle:
        script = [call_turn("weather", message), text_turn("Done.")]
        agent = scripted_agent([connection.tool], script).agent
        return agent.run("Ask the remote agent.", signal=signal)

    completed = await run("tck-complete-task weather").result
    asking = scripted_agent(
        [connection.tool], [call_turn("weather", "tck-input-required weather"), text_turn("Done.")]
    )
    resumed = await until_done(asking.agent, "Ask the remote agent.", ["Paris"])

    controller = AbortController()
    waiting = test.waiting()
    in_flight = run("tck-wait", controller.signal)
    result = asyncio.ensure_future(in_flight.result)
    await asyncio.wait({waiting, result}, return_when=asyncio.FIRST_COMPLETED)
    controller.abort(RuntimeError("the caller stops"))
    aborted = await result

    failed = await run("tck-fail-task weather").result
    return Flows(wire=wire, completed=completed, resumed=resumed, aborted=aborted, failed=failed)


class VersionsTest(OfflineAsyncTestCase):
    """the TCK client requirements and ACTS CLIENT-CAP-001."""

    async def test_versions(self) -> None:
        """FR-ACF3: given VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001 and CLIENT-CAP-001 on
        the server, a served card whose interface declares protocolVersion 1.0.1 and tenant t1,
        the SDK handler built on the same card declaring 1.0 (the adaptation of FR-ACF1), and a
        card with no tenant, when connectA2a and runs that complete a task, ask and are resumed
        until completion, are aborted in flight, and end on a failed task, then every recorded
        request, the card request and the resumed round included, carries A2A-Version exactly
        1.0; the 1.0.1 interface is selected; with t1, every JSON-RPC request’s params.tenant is
        t1, and without, none holds tenant; every JSON-RPC method these runs sent is SendMessage
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        with_tenant = await flows(card("1.0.1", {"tenant": "t1"}), card("1.0", {"tenant": "t1"}))
        without_tenant = await flows(card("1.0"), card("1.0"))

        for flow in (with_tenant, without_tenant):
            self.assertEqual(flow.completed.stop_reason, "end")
            self.assertEqual(flow.resumed.asked, ["Which city?"])
            self.assertEqual(flow.resumed.result.stop_reason, "end")
            self.assertEqual(flow.aborted.stop_reason, "aborted")
            self.assertEqual(flow.failed.stop_reason, "end")

            # One card request, then complete, ask, resumed round, abort, fail: to the interface.
            requests = flow.wire.requests
            self.assertEqual(
                [f"{recorded.method} {recorded.url}" for recorded in requests],
                [f"GET {CARD_URL}", *[f"POST {RPC_URL}"] * 5],
            )
            self.assertEqual([recorded.header("A2A-Version") for recorded in requests], ["1.0"] * 6)
            rpc = flow.wire.posts()
            self.assertEqual([recorded.rpc_method for recorded in rpc], [SEND_MESSAGE] * 5)
            self.assertEqual(flow.wire.refused, [])

        def tenants(flow: Flows) -> list[object]:
            return [recorded.params.get("tenant", "(none)") for recorded in flow.wire.posts()]

        self.assertEqual(tenants(with_tenant), ["t1"] * 5)
        self.assertEqual(tenants(without_tenant), ["(none)"] * 5)
