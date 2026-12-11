# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/tool-name-cardinality.test.ts
"""A tool name the model made up stays out of span names and metric labels (`lugos-9tm.6`).

For a call refused as unknown_tool or tool_not_offered, the span is named `execute_tool` and
`gen_ai.tool.name` is `_OTHER` on the span and on `gen_ai.execute_tool.duration`, so that span
names and metric series stay bounded; the name the model gave is recorded, as
`lugos.tool.requested_name`, only with content "span".
"""

import json
from collections.abc import Sequence
from dataclasses import replace

from lugos.core import (
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    Middleware,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    TextDeltaPart,
    ToolCall,
    define_agent,
)
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, seeded_random

from ..support.recording import RecordingMeter, RecordingTracer, tool

TOOL_DURATION = "gen_ai.execute_tool.duration"


def _offer_a(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
    return replace(request, tools=tuple(spec for spec in request.tools if spec.name == "a"))


def calling(names: Sequence[str]) -> Agent:
    """Return an agent with tools a and b, offering only a, whose model calls `names`."""
    calls: list[ModelStreamPart] = [
        ToolCall(call_id=f"c{index + 1}", name=name, input="{}") for index, name in enumerate(names)
    ]
    return define_agent(
        name="reader",
        model=fake_model(
            [
                [*calls, FinishPart(finish_reason=FinishReason(unified="tool-calls"))],
                [
                    TextDeltaPart(delta="Done."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[tool("a"), tool("b")],
        middleware=[Middleware(prepare_model=_offer_a)],
        budget=Budget(max_steps=3),
    )


class ToolNameCardinalityTest(OfflineAsyncTestCase):
    """Refused tool names are bounded in spans and metrics."""

    async def test_refused_names(self) -> None:
        """given a model that calls a, a tool b that the step did not offer and a made-up tool,
        when the run is traced with a meter and content 'none', then the refused calls' spans
        are named execute_tool with gen_ai.tool.name _OTHER and their error code, their
        durations are labelled _OTHER, and no span or measurement holds the made-up name; with
        content 'span' it is recorded as lugos.tool.requested_name
        """
        for content in ("none", "span"):
            tracer, meter = RecordingTracer(), RecordingMeter()
            traced = traced_agent(
                calling(["a", "b", "secret_tool_9"]), tracer=tracer, meter=meter, content=content
            )
            await traced.run("Go").result
            tools = [span for span in tracer.spans if span.name.startswith("execute_tool")]
            by_call = {str(span.attributes["gen_ai.tool.call.id"]): span for span in tools}
            self.assertEqual(by_call["c1"].name, "execute_tool a")
            self.assertEqual(by_call["c1"].attributes["gen_ai.tool.name"], "a")
            for call_id, code, requested in (
                ("c2", "tool_not_offered", "b"),
                ("c3", "unknown_tool", "secret_tool_9"),
            ):
                span = by_call[call_id]
                self.assertEqual(span.name, "execute_tool", call_id)
                self.assertEqual(span.attributes["gen_ai.tool.name"], "_OTHER", call_id)
                self.assertEqual(span.attributes["error.type"], code, call_id)
                self.assertEqual(
                    span.attributes.get("lugos.tool.requested_name"),
                    requested if content == "span" else None,
                    call_id,
                )
            labels = sorted(each.attributes["gen_ai.tool.name"] for each in meter.of(TOOL_DURATION))
            self.assertEqual(labels, ["_OTHER", "_OTHER", "a"])
            if content == "none":
                recorded = json.dumps(
                    [
                        [[span.name, span.attributes] for span in tools],
                        [[each.name, dict(each.attributes)] for each in meter.measurements],
                    ]
                )
                self.assertNotIn("secret_tool_9", recorded)

    async def test_random_names(self) -> None:
        """given 50 runs whose model calls a random made-up tool name, when they are traced
        with a meter, then the tool spans have one name and the tool durations one label set
        """
        random = seeded_random(9)
        tracer, meter = RecordingTracer(), RecordingMeter()
        for _ in range(50):
            length = random.int(1, 64)
            name = "".join(chr(random.int(33, 126)) for _ in range(length))
            await traced_agent(calling([f"x{name}"]), tracer=tracer, meter=meter).run("Go").result
        names = {span.name for span in tracer.spans if "gen_ai.tool.call.id" in span.attributes}
        self.assertEqual(names, {"execute_tool"})
        sets = {json.dumps(dict(each.attributes)) for each in meter.of(TOOL_DURATION)}
        self.assertEqual(len(sets), 1)
