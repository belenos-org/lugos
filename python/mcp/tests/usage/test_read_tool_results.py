# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/read-tool-results.test.ts
"""Task: read what a server's tool calls give the model, results and failures alike.

The README's failure cases show an `isError` result and a denied tool call; this file shows each
kind of result the model receives, as a value: once connected, nothing raises.
"""

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.runs import text_turn
from ..support.server import McpServer, Retry, text_result, tool


def calling(*calls: tuple[str, str]) -> list[ModelStreamPart]:
    """Return a model turn that calls each `(name, input)`, the input as the model wrote it."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"c{index}", name=name, input=input)
        for index, (name, input) in enumerate(calls, start=1)
    ]
    return [*parts, FinishPart(finish_reason=FinishReason(unified="tool-calls"))]


IMAGE: JsonValue = {"type": "image", "data": "", "mimeType": "image/png"}


class ReadToolResultsTest(OfflineAsyncTestCase):
    """read what the model receives from a server’s tools."""  # noqa: RUF002 (the reference's)

    async def test_results(self) -> None:
        """FR-MCP4: given tools returning structuredContent, only content, isError: true, and one
        whose server handler throws, when a run calls them, then the model receives the
        structured content, the content array, a tool_failed error with the isError text, and a
        tool_failed error with the handler’s error message, and the run ends end
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)

        def answer(name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
            if name == "structured":
                return {
                    "content": [{"type": "text", "text": '{"total":3}'}],
                    "structuredContent": {"total": 3},
                }
            if name == "plain":
                return text_result("three items")
            if name == "failing":
                return {**text_result("quota exceeded"), "isError": True}
            # A handler that raises answers with a JSON-RPC error: a protocol error for the client.
            raise RuntimeError("the handler broke")

        names = ["structured", "plain", "failing", "throwing"]
        server = McpServer("shop", [tool(name) for name in names], call=answer)
        connection = await connect_mcp(url="http://shop.test/mcp", transport=server)
        agent = define_agent(
            name="shopper",
            model=fake_model([calling(*((name, "{}") for name in names)), text_turn("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        results: list[ToolResult] = []
        stop_reason = ""
        async for event in agent.run("Check the cart."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)
            if isinstance(event, RunFinished):
                stop_reason = str(event.stop_reason)
        await connection.close()

        self.assertEqual(stop_reason, "end")
        self.assertEqual(len(server.calls("tools/call")), 4)
        self.assertEqual(
            [(result.name, result.kind) for result in results],
            [
                ("structured", "value"),
                ("plain", "value"),
                ("failing", "error"),
                ("throwing", "error"),
            ],
        )
        self.assertEqual(
            [result.output for result in results[:3]],
            [
                {"total": 3},
                [{"type": "text", "text": "three items"}],
                {"code": "tool_failed", "message": "quota exceeded"},
            ],
        )
        thrown = results[3].output
        assert isinstance(thrown, dict)
        self.assertEqual(thrown["code"], "tool_failed")
        self.assertIn("the handler broke", str(thrown["message"]))

    async def test_arguments(self) -> None:
        """given a model that calls a tool with arguments that are not a JSON object, when the
        run executes it, then the model receives an input_invalid error and nothing is sent to
        the server; an object reaches the handler of a tool registered with an input schema as
        its arguments
        """
        schema: JsonValue = {"type": "object", "properties": {"text": {"type": "string"}}}

        # A tool with an input schema: the model's input reaches the handler as its arguments.
        def echo(_name: str, args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
            return text_result(str(args.get("text", "echoed")))

        server = McpServer("echo", [tool("echo", "Echoes.", inputSchema=schema)], call=echo)
        connection = await connect_mcp(url="http://echo.test/mcp", transport=server)
        inputs = ["[1]", '"text"', "null", '{"text":"ping"}']
        agent = define_agent(
            name="echoer",
            model=fake_model([calling(*(("echo", input) for input in inputs)), text_turn("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        results = [
            event.result
            async for event in agent.run("Echo.")
            if isinstance(event, ToolResultReported)
        ]
        await connection.close()

        refused = {"code": "input_invalid", "message": "the arguments must be an object"}
        self.assertEqual(
            [result.output for result in results],
            [refused, refused, refused, [{"type": "text", "text": "ping"}]],
        )
        self.assertEqual(len(server.calls("tools/call")), 1)
        # The model saw the schema the server declared.
        self.assertEqual(connection.tools[0].input_schema, schema)

    async def test_error_texts(self) -> None:
        """given isError results with several text parts and with an image only, when a run calls
        them, then the model receives tool_failed errors whose message is the text parts on
        separate lines, or a fixed message when there is no text
        """

        def render(name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
            if name == "texts":
                first: JsonValue = {"type": "text", "text": "first"}
                second: JsonValue = {"type": "text", "text": "second"}
                return {"content": [first, IMAGE, second], "isError": True}
            return {"content": [IMAGE], "isError": True}

        server = McpServer(
            "render",
            [tool("texts", "Fails with two texts."), tool("image", "Fails with an image.")],
            call=render,
        )
        connection = await connect_mcp(url="http://render.test/mcp", transport=server)
        agent = define_agent(
            name="renderer",
            model=fake_model([calling(("texts", "{}"), ("image", "{}")), text_turn("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        results = [
            event.result
            async for event in agent.run("Render.")
            if isinstance(event, ToolResultReported)
        ]
        await connection.close()

        self.assertEqual(
            [(result.kind, result.output) for result in results],
            [
                ("error", {"code": "tool_failed", "message": "first\nsecond"}),
                ("error", {"code": "tool_failed", "message": "the MCP tool reported an error"}),
            ],
        )
