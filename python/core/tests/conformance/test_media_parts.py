# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The reference's verdict on each part list of `conformance/fixtures/media/parts.json`."""

from lugos.core import (
    AgentEvent,
    Budget,
    ContentPart,
    JsonValue,
    LugosError,
    RunFinished,
    Tool,
    ToolContext,
    ToolResultReported,
    define_agent,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.media import fixture, loose_parts
from ..support.scripted_model import ScriptedModel, text_turn, tool_turn


async def as_input(parts: list[ContentPart]) -> JsonValue:
    """Return the verdict on `parts` as run input, as the fixture writes it."""
    model = ScriptedModel([text_turn(["ok"])])
    agent = define_agent(name="a", model=model, budget=Budget(max_steps=1))
    events: list[AgentEvent] = []
    try:
        events = [event async for event in agent.run(parts)]
    except LugosError as error:
        if events or model.requests:
            return {"refused": "after an event or a model call"}
        return {
            "error": {"name": type(error).__name__, "code": error.code, "message": error.message}
        }
    if events[-1:] != [RunFinished(stop_reason="end", output="ok")] or len(model.requests) != 1:
        return {"accepted": "but the run did not end"}
    return {"accepted": True}


async def as_tool_content(parts: list[ContentPart]) -> JsonValue:
    """Return the verdict on `parts` as the tool content a tool returns."""
    model = ScriptedModel([tool_turn([("c1", "snap", "{}")]), text_turn(["ok"])])

    def snap(_input: object, _ctx: ToolContext) -> object:
        return tool_content(parts, {"ok": True})

    tool = Tool[object](
        name="snap",
        description="Snaps.",
        input_schema={"type": "object"},
        effect="read",
        execute=snap,
    )
    agent = define_agent(name="a", model=model, tools=[tool], budget=Budget(max_steps=2))
    events = [event async for event in agent.run("Snap it.")]
    result = next(event.result for event in events if isinstance(event, ToolResultReported))
    if result.kind == "content":
        return {"accepted": True}
    return {"error": result.output} if result.kind == "error" else {"kind": result.kind}


class MediaPartsTest(OfflineAsyncTestCase):
    """Each part list gets the reference's verdict, as run input and as tool content."""

    async def test_verdicts(self) -> None:
        """FR-PMD3: given every case of conformance/fixtures/media/parts.json, as run input and
        as tool content, when run is called or a tool returns the parts, then each verdict equals
        the reference's: accepted, or LugosConfigError with the reference's message naming the
        index and rule (tool content: tool_failed with the reference's text); a refused input
        emits no event and makes no model call
        """
        cases = fixture("parts.json")["cases"]
        assert isinstance(cases, list)
        self.assertEqual(len(cases), 87)
        for case in cases:
            assert isinstance(case, dict)
            with self.subTest(str(case["name"])):
                parts = loose_parts(case["parts"])
                if case["where"] == "run input":
                    verdict = await as_input(parts)
                else:
                    verdict = await as_tool_content(parts)
                self.assertEqual(verdict, case["verdict"])
