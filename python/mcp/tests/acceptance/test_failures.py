# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PRO14: what connect_mcp and its tool calls do with what they cannot use.

Before the connection, a failure raises `LugosError` code `mcp_unavailable` (no other protocol
version is tried, no redirect followed, D-51); once connected, every failure is a
tool result.
The aborted tool call replays the reference's recorded exchange (`conformance/fixtures/mcp/
abort.json`).
"""

import asyncio
import json
from collections.abc import Callable, Sequence
from typing import Never

from lugos.core import (
    AbortController,
    AbortSignal,
    Approved,
    Budget,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    LugosError,
    RunHandle,
    Tool,
    ToolContext,
    ToolResultReported,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.mcp import McpToolInfo, connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

from ..support.exchanges import FIXTURES, Replay, chunks, read_fixture, requests_of
from ..support.runs import call_turn, scripted_agent, text_turn, turns_of
from ..support.server import (
    YES_NO,
    McpServer,
    Recorded,
    Retry,
    form,
    input_required,
    json_response,
    text_result,
    tool,
)

URL = "http://tools.test/mcp"


def redirect(recorded: Recorded, _index: int) -> HttpResponse:
    """Return a 307 to another URL, whatever the request, with a body a client could misread."""
    result = {
        "resultType": "complete",
        "supportedVersions": ["2026-07-28"],
        "tools": [],
        "content": [],
    }
    body = json.dumps({"jsonrpc": "2.0", "id": recorded.body["id"], "result": result})
    headers = {"location": "http://elsewhere.test/mcp", "content-type": "application/json"}
    return HttpResponse(status=307, headers=headers, body=chunks(body.encode()))


def echo(_name: str, args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
    """Return the arguments as structured content."""
    return {"content": [], "structuredContent": args}


async def outputs(handle: RunHandle) -> list[JsonValue]:
    """Return the outputs of the tool results among a run's events."""
    return [event.result.output async for event in handle if isinstance(event, ToolResultReported)]


def code_of(output: JsonValue) -> JsonValue:
    """Return the code of an error output."""
    return output.get("code") if isinstance(output, dict) else None


async def call_once(tools: Sequence[Tool[Never]], name: str, args: JsonValue) -> list[JsonValue]:
    """Return the outputs of a run whose model calls `name` once with `args`."""
    agent, _ = scripted_agent(tools, [call_turn((name, args)), text_turn("Done.")])
    return await outputs(agent.run("Go."))


class FailuresTest(OfflineAsyncTestCase):
    """connect_mcp and its tool calls, given what they cannot use."""

    async def test_failures(self) -> None:
        """FR-PRO14: given a transport that raises, a server answering another protocol version,
        a 3xx answer at connection and to a tools/call, an SSE body and a JSON body, a JSON-RPC
        error, a reserved _meta key, an effects key no tool has, a carry lugos did not write, an
        approved answer without content, max_rounds exceeded and the recorded tool call aborted
        in flight, when connect_mcp connects and tool calls run, then each gets the reference's
        outcome
        """
        # A transport that raises: mcp_unavailable, after one attempt.
        sent: list[HttpRequest] = []

        class Raising:
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                sent.append(request)
                raise OSError("connection refused")

        with self.assertRaises(LugosError) as raised:
            await connect_mcp(url=URL, transport=Raising())
        self.assertEqual(raised.exception.code, "mcp_unavailable")
        self.assertIn("connection refused", str(raised.exception))
        self.assertEqual(len(sent), 1)

        # Another protocol version, offered by discovery or by a -32022 error: no second
        # version is tried.
        def older(recorded: Recorded, _index: int) -> HttpResponse:
            result: JsonValue = {"resultType": "complete", "supportedVersions": ["2025-11-25"]}
            return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "result": result})

        def unsupported(recorded: Recorded, _index: int) -> HttpResponse:
            error: JsonValue = {
                "code": -32022,
                "message": "Unsupported",
                "data": {"supported": ["2025-11-25"]},
            }
            return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "error": error}, 400)

        for answer in (older, unsupported):
            server = McpServer("older", [], wire=answer)
            with self.subTest(answer.__name__), self.assertRaises(LugosError) as refused:
                await connect_mcp(url=URL, transport=server)
            self.assertEqual(refused.exception.code, "mcp_unavailable")
            self.assertEqual(
                [r.header("mcp-protocol-version") for r in server.requests], ["2026-07-28"]
            )

        # A 3xx at connection: mcp_unavailable, the redirect not followed.
        moved = McpServer("moved", [], wire=redirect)
        with self.assertRaises(LugosError) as redirected:
            await connect_mcp(url=URL, transport=moved)
        self.assertEqual(redirected.exception.code, "mcp_unavailable")
        self.assertIn("HTTP 307, a redirect lugos does not follow", str(redirected.exception))
        self.assertEqual([r.request.url for r in moved.requests], [URL])

        # A 3xx to a tools/call: tool_failed, the redirect not followed.
        def moved_call(recorded: Recorded, index: int) -> HttpResponse | None:
            return redirect(recorded, index) if recorded.method == "tools/call" else None

        later = McpServer("later", [tool("echo")], call=echo, wire=moved_call)
        connection = await connect_mcp(url=URL, transport=later)
        (failed,) = await call_once(connection.tools, "echo", {"a": 1})
        self.assertEqual(code_of(failed), "tool_failed")
        self.assertIn("HTTP 307, a redirect lugos does not follow", str(failed))
        self.assertEqual(len(later.calls("tools/call")), 1)
        self.assertEqual({r.request.url for r in later.requests}, {URL})

        # An SSE body and a JSON body read alike.
        read: list[list[JsonValue]] = []
        for sse in (True, False):
            server = McpServer("echo", [tool("echo")], call=echo, sse=sse)
            connection = await connect_mcp(url=URL, transport=server)
            read.append(await call_once(connection.tools, "echo", {"a": [1, "é"]}))
        self.assertEqual(read, [[{"a": [1, "é"]}], [{"a": [1, "é"]}]])

        # A JSON-RPC error: a failed tool result carrying the server's message.
        def broken(_name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
            raise ValueError("the database is down")

        server = McpServer("broken", [tool("echo")], call=broken)
        connection = await connect_mcp(url=URL, transport=server)
        (error,) = await call_once(connection.tools, "echo", {})
        self.assertEqual(code_of(error), "tool_failed")
        self.assertIn("the database is down", str(error))

        # A reserved _meta key fails the tool call, before anything is sent.
        def reserved(_ctx: ToolContext) -> dict[str, str]:
            return {"io.modelcontextprotocol/clientInfo": "mine"}

        server = McpServer("echo", [tool("echo")], call=echo)
        connection = await connect_mcp(url=URL, transport=server, meta=reserved)
        (meta,) = await call_once(connection.tools, "echo", {})
        self.assertEqual(code_of(meta), "tool_failed")
        self.assertEqual(server.calls("tools/call"), [])
        allowed = McpServer("echo", [tool("echo")], call=echo)
        connection = await connect_mcp(
            url=URL, transport=allowed, meta=lambda _ctx: {"example.com/trace": "t-1"}
        )
        await call_once(connection.tools, "echo", {})
        (call,) = allowed.calls("tools/call")
        trace = call.params["_meta"]
        assert isinstance(trace, dict)
        self.assertEqual(trace["example.com/trace"], "t-1")

        # An effects key no tool has.
        with self.assertRaisesRegex(LugosConfigError, "nope"):
            await connect_mcp(
                url=URL, transport=McpServer("echo", [tool("echo")]), effects={"nope": "read"}
            )

        await self._rounds()
        await self._abort()

    async def test_pages_and_answer_ids(self) -> None:
        """Given a tools/list that repeats its cursor and its page, one that never ends, and an
        answer in a JSON body whose JSON-RPC id is another request's or missing, when connect_mcp
        lists the tools and a tool call runs, then the repeated page ends the listing, the
        listing stops at 64 pages with mcp_unavailable as the SDK's walk does, and the stray
        answer is refused: mcp_unavailable at connection, tool_failed in a tool call
        """

        # A page that repeats the previous page's cursor and tools ends the listing, unlisted.
        def repeating(recorded: Recorded, index: int) -> HttpResponse | None:
            if recorded.method != "tools/list":
                return None
            name = "first" if "cursor" not in recorded.params else "second"
            result: dict[str, JsonValue] = {"resultType": "complete", "tools": [tool(name)]}
            if index < 100:  # a guard: a listing that does not stop ends here, its tools counted
                result["nextCursor"] = "c"
            return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "result": result})

        server = McpServer("repeating", [], wire=repeating)
        seen: list[str] = []

        def saw(info: McpToolInfo) -> bool:
            seen.append(info.name)
            return False

        await connect_mcp(url=URL, transport=server, include=saw)
        self.assertEqual(seen, ["first", "second"])
        self.assertEqual(len(server.calls("tools/list")), 3)

        # 64 pages are listed; a 64th page that still has a cursor is the SDK's
        # ListPaginationExceeded, and no 65th page is asked for.
        full = McpServer("full", [tool(f"t{i}") for i in range(64)], page_size=1)
        listed = await connect_mcp(url=URL, transport=full)
        self.assertEqual(len(listed.tools), 64)
        endless = McpServer("endless", [tool(f"t{i}") for i in range(65)], page_size=1)
        with self.assertRaises(LugosError) as exceeded:
            await connect_mcp(url=URL, transport=endless)
        self.assertEqual(exceeded.exception.code, "mcp_unavailable")
        self.assertEqual(
            str(exceeded.exception),
            f"MCP server {URL}: tools/list: exceeded listMaxPages (64); server pagination did not"
            " terminate",
        )
        self.assertEqual(len(endless.calls("tools/list")), 64)

        # An answer whose id is another request's, or missing, answers nothing (D-52).
        def stray(
            method: str, id: JsonValue | None
        ) -> Callable[[Recorded, int], HttpResponse | None]:
            def answer(recorded: Recorded, _index: int) -> HttpResponse | None:
                if recorded.method != method:
                    return None
                result: JsonValue = {"resultType": "complete", "tools": [], "content": []}
                message: dict[str, JsonValue] = {"jsonrpc": "2.0", "result": result}
                return json_response(message if id is None else {**message, "id": id})

            return answer

        # D-52: the reference waits for its timeout on another request's id, accepts the
        # untagged 0 (the SDK coerces it to its own id 0) and refuses no id at once;
        # Python refuses all three at once.
        for id in ("lugos-other:0", 0, None):
            with self.subTest(id=id):
                listing = McpServer("stray", [tool("echo")], wire=stray("tools/list", id))
                with self.assertRaises(LugosError) as refused:
                    await connect_mcp(url=URL, transport=listing)
                self.assertEqual(refused.exception.code, "mcp_unavailable")
                self.assertIn("unknown message ID", str(refused.exception))
                calling = McpServer("stray", [tool("echo")], wire=stray("tools/call", id))
                connection = await connect_mcp(url=URL, transport=calling)
                (failed,) = await call_once(connection.tools, "echo", {})
                self.assertEqual(code_of(failed), "tool_failed")
                self.assertIn("unknown message ID", str(failed))

    async def _rounds(self) -> None:
        """Check a foreign carry, an approved answer without content and max_rounds exceeded."""

        def asking(_name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
            if retry.input_responses is None:
                return input_required({"confirm": form("Sure?", YES_NO)}, "state-1")
            return text_result("done")

        server = McpServer("asker", [tool("ask")], call=asking)
        connection = await connect_mcp(url=URL, transport=server, max_rounds=1)
        agent = define_agent(
            name="asker",
            model=fake_model([call_turn(("ask", {})), text_turn("Done."), text_turn("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        asked = await agent.run("Go.").result
        assert asked.state is not None
        request_id = asked.state.approvals[0].request_id

        # A carry lugos did not write: tool_failed, nothing sent.
        edited = run_state_to_json(asked.state)
        approvals = edited["approvals"]
        assert isinstance(approvals, list) and isinstance(approvals[0], dict)
        approvals[0]["carry"] = {"pending": "confirm"}
        foreign = run_state_from_json(json.loads(json.dumps(edited)))
        approved = {request_id: Approved(content={"ok": True})}
        (carried,) = await outputs(agent.run(resume=foreign, approvals=approved))
        self.assertEqual(
            carried,
            {"code": "tool_failed", "message": "the MCP call’s carry is not one lugos wrote"},  # noqa: RUF001
        )
        # An approved answer without content: the core refuses it before the run; the tool call
        # would end input_invalid (tests/unit/test_rounds.py), and nothing is sent.
        with self.assertRaises(LugosConfigError):
            agent.run(resume=asked.state, approvals={request_id: Approved()})
        self.assertEqual(len(server.calls("tools/call")), 1)

        # max_rounds exceeded: the reference's round-limit result.
        def endless(_name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
            return input_required(None, f"{retry.request_state or ''}+")

        rounds = McpServer("endless", [tool("ask")], call=endless)
        connection = await connect_mcp(url=URL, transport=rounds, max_rounds=3)
        (limited,) = await call_once(connection.tools, "ask", {})
        self.assertEqual(
            limited,
            {"code": "tool_failed", "message": "the MCP server asked for input more than 3 times"},
        )
        self.assertEqual(len(rounds.calls("tools/call")), 4)

    async def _abort(self) -> None:
        """Check the recorded tool call aborted in flight: the run ends aborted, nothing after."""
        fixture = read_fixture(FIXTURES / "abort.json")
        replay = Replay(fixture["exchanges"])
        connection = await connect_mcp(
            url=str(fixture["url"]), transport=replay, ids=sequential_ids(str(fixture["ids"]))
        )
        agent, _ = scripted_agent(connection.tools, turns_of(fixture["script"]), max_steps=2)
        controller = AbortController()
        result = asyncio.ensure_future(agent.run("Wait.", signal=controller.signal).result)
        await replay.in_flight.wait()
        controller.abort()
        self.assertEqual(str((await result).stop_reason), fixture["stopReason"])
        self.assertTrue(replay.signals[-1].aborted)
        self.assertEqual(len(replay.sent), fixture["afterAbort"])
        self.assertEqual(replay.sent, requests_of(fixture["exchanges"]))
        await connection.close()
