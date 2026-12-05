# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/record-message-content.test.ts
"""Task: record message content in spans, for a tracing backend allowed to hold it.

Content is off by default: spans then hold no input, output, tool arguments or tool results.
With `content="span"`, the agent span holds the run's input and output and each tool span the
tool call's arguments and result. This page shows a structured output, and what is never
recorded: system instructions, error messages and provider data.
"""

import json
from typing import Literal

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonValue,
    OutputSchema,
    ProviderDataPart,
    RunResult,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolError,
    Valid,
    define_agent,
)
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordedSpan, RecordingTracer

CONTENT_KEYS = (
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.system_instructions",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
)
"""The attributes that hold message content, recorded only with `content="span"`."""


def answer(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Validate the structured answer `{status}`."""
    if isinstance(value, dict) and isinstance(value.get("status"), str):
        return Valid(value={"status": value["status"]})
    return Invalid(issues=(Issue(message="status must be a string"),))


async def support_run(
    content: Literal["none", "span"] | None,
) -> tuple[RunResult, list[RecordedSpan]]:
    """Run the support agent traced with `content`; return its result and its spans."""
    tracer = RecordingTracer()
    lookup: Tool[object] = Tool(
        name="lookup_order",
        description="Look up an order.",
        input_schema={"type": "object"},
        effect="read",
        execute=lambda _input, _ctx: {"found": "shipped"},
    )
    audit: Tool[object] = Tool(
        name="audit",
        description="Look up an order.",
        input_schema={"type": "object"},
        effect="read",
        execute=lambda _input, _ctx: ToolError(
            code="tool_failed", message="audit log of user u-1 is down"
        ),
    )
    agent = define_agent(
        name="support",
        instructions="Answer in JSON. Internal policy P-7.",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="lookup_order", input='{"id":"A-1"}'),
                    ToolCall(call_id="c2", name="audit", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta='{"status":'),
                    TextDeltaPart(delta='"shipped"}'),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[lookup, audit],
        output=OutputSchema(
            schema={
                "type": "object",
                "properties": {"status": {"type": "string"}},
                "required": ["status"],
            },
            validate=answer,
        ),
        budget=Budget(max_steps=4),
    )
    # Leave `content` out, or set it to "none", to record no content: the default.
    traced = (
        traced_agent(agent, tracer=tracer)
        if content is None
        else traced_agent(agent, tracer=tracer, content=content)
    )
    result = await traced.run("Where is order A-1?").result
    return result, tracer.spans


def texts(spans: list[RecordedSpan]) -> str:
    """Return every text a span exposes: its attributes and its status."""
    return json.dumps([[span.attributes, span.status] for span in spans])


def messages(role: str, text: str) -> list[JsonValue]:
    """Return the conventions' message list of one text part."""
    return [{"role": role, "parts": [{"type": "text", "content": text}]}]


class RecordMessageContentTest(OfflineAsyncTestCase):
    """Record message content."""

    async def test_content(self) -> None:
        """FR-OT4: given an agent with a structured output traced with the default options, then
        with content 'span', when each run ends, then by default no span holds a content
        attribute nor any of the run's text; with 'span' the agent span records the input and
        the output as its JSON text and the tool span the parsed arguments and the result, and
        never the instructions nor an error message
        """
        # By default: the spans' shape and outcomes, never the conversation.
        for content in (None, "none"):
            _, quiet = await support_run(content)
            self.assertEqual(len(quiet), 5)
            for span in quiet:
                for key in CONTENT_KEYS:
                    self.assertNotIn(key, span.attributes)
            for text in ("Where is order", "A-1", "shipped", "P-7", "u-1"):
                self.assertNotIn(text, texts(quiet))

        # With content="span".
        result, spans = await support_run("span")
        self.assertEqual(result.output, {"status": "shipped"})

        def named(name: str) -> RecordedSpan:
            return next(span for span in spans if span.name == name)

        run = named("invoke_agent support").attributes
        self.assertEqual(run["gen_ai.input.messages"], messages("user", "Where is order A-1?"))
        # A structured output is recorded as its JSON text.
        self.assertEqual(
            run["gen_ai.output.messages"], messages("assistant", '{"status":"shipped"}')
        )
        lookup = named("execute_tool lookup_order").attributes
        self.assertEqual(lookup["gen_ai.tool.call.arguments"], {"id": "A-1"})  # parsed
        self.assertEqual(lookup["gen_ai.tool.call.result"], {"found": "shipped"})
        self.assertEqual(named("execute_tool audit").attributes["error.type"], "tool_failed")
        # The structured answer streams as text: its time to first chunk is recorded.
        answering = next(
            span
            for span in spans
            if span.name == "chat model" and span.attributes["lugos.step"] == 2
        )
        self.assertIsInstance(
            answering.attributes["gen_ai.response.time_to_first_chunk"], (int, float)
        )

        self.assertNotIn("gen_ai.system_instructions", texts(spans))
        self.assertNotIn("Internal policy P-7", texts(spans))
        self.assertNotIn("u-1", texts(spans))  # error messages may hold personal data

    async def test_provider_data(self) -> None:
        """FR-PD4: given a model reply holding provider data, such as a signed thinking block,
        kept in the run's history and traced with content 'span', when the run ends, then no
        span attribute or span event holds the provider data
        """
        tracer = RecordingTracer()
        agent = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        # A provider's opaque data, kept in the run's history.
                        ProviderDataPart(source="s/p:m", data={"sig": "SIG-PROVIDER-DATA-5c1e"}),
                        TextDeltaPart(delta="Looking."),
                        ToolCall(call_id="c1", name="lookup_order", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Done."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[
                Tool(
                    name="lookup_order",
                    description="Look up an order.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=lambda _input, _ctx: {"ok": True},
                )
            ],
            budget=Budget(max_steps=4),
        )
        result = await traced_agent(agent, tracer=tracer, content="span").run("Question").result
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(len(tracer.spans), 4)
        # The recording tracer has no span events: lugos adds none (the tracer protocol has no
        # method for them), so the attributes are all a span holds.
        for span in tracer.spans:
            self.assertNotIn("SIG-PROVIDER-DATA-5c1e", json.dumps(span.attributes))
