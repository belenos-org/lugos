# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/trace-agent-runs.test.ts
"""Task: trace an agent's runs with your own tracer.

This page shows the span tree, how a model id becomes the provider and model attributes, nesting
under your own span, and the mistake that gives no span at all. The recording tracer stands for
the application's; with OpenTelemetry, pass an adapter over your provider's tracer (README).
"""

from datetime import UTC, datetime

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    define_agent,
)
from lugos.otel import GEN_AI_SEMCONV, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

from ..support.recording import RecordingTracer

LOOKUP: Tool[object] = Tool(
    name="lookup_order",
    description="Look up an order.",
    input_schema={"type": "object", "properties": {"id": {"type": "string"}}},
    effect="read",
    execute=lambda _input, _ctx: {"status": "shipped"},
)


class TraceAgentRunsTest(OfflineAsyncTestCase):
    """Trace agent runs."""

    async def test_span_tree(self) -> None:
        """given an agent wrapped with tracedAgent and my tracer, when a run calls a tool then
        answers, then one invoke_agent span parents a CLIENT chat span per model call and an
        execute_tool span per tool call, timed by my clock
        """
        # The application's own tracer; in production, one exporting to your tracing backend.
        tracer = RecordingTracer()
        agent = define_agent(
            name="support",
            # A model id is `<provider>:<model>`, split on its first ':' only.
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="lookup_order", input='{"id":"A-1"}'),
                        FinishPart(
                            finish_reason=FinishReason(unified="tool-calls"),
                            usage=ReportedUsage(input_tokens=80, output_tokens=12),
                        ),
                    ],
                    [
                        TextDeltaPart(delta="Order A-1 "),
                        TextDeltaPart(delta="has shipped."),
                        FinishPart(
                            finish_reason=FinishReason(unified="stop"),
                            usage=ReportedUsage(input_tokens=110, output_tokens=7),
                        ),
                    ],
                ],
                id="local:small-model:3b",
            ),
            tools=[LOOKUP],
            budget=Budget(max_steps=4),
        )
        start = int(datetime(2026, 1, 1, tzinfo=UTC).timestamp() * 1000)
        # Leave the clock out in production: the system time.
        traced = traced_agent(agent, tracer=tracer, clock=fixed_clock(start, 250))
        self.assertEqual(traced.name, "support")

        result = await traced.run("Where is order A-1?").result
        self.assertEqual(result.stop_reason, "end")

        # Children end first, the agent span last.
        self.assertEqual(
            [span.name for span in tracer.ended],
            [
                "chat small-model:3b",
                "execute_tool lookup_order",
                "chat small-model:3b",
                "invoke_agent support",
            ],
        )
        run = tracer.one("invoke_agent support")
        first_chat, second_chat = tracer.named("chat small-model:3b")
        tool = tracer.one("execute_tool lookup_order")

        self.assertEqual(run.kind, "internal")
        self.assertIsNone(run.parent)  # a root span, without the `parent` option
        for child in (first_chat, tool, second_chat):
            self.assertIs(child.parent, run)
        expected_run = {
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.name": "support",
            "gen_ai.request.model": "small-model:3b",
            "gen_ai.usage.input_tokens": 190,  # the run's totals
            "gen_ai.usage.output_tokens": 19,
            "lugos.stop_reason": "end",
        }
        self.assertEqual({key: run.attributes.get(key) for key in expected_run}, expected_run)
        self.assertIsInstance(run.attributes["lugos.run.id"], str)

        self.assertEqual(first_chat.kind, "client")
        expected_chat = {
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": "local",
            "gen_ai.request.model": "small-model:3b",
            "gen_ai.request.stream": True,
            "gen_ai.agent.name": "support",
            "lugos.step": 1,
            "gen_ai.usage.input_tokens": 80,  # this model call's usage
            "gen_ai.usage.output_tokens": 12,
        }
        self.assertEqual(
            {key: first_chat.attributes.get(key) for key in expected_chat}, expected_chat
        )
        self.assertNotIn("lugos.stop_reason", first_chat.attributes)
        # In seconds, from the step's start to its first text chunk: one clock tick.
        self.assertEqual(second_chat.attributes["lugos.step"], 2)
        self.assertEqual(second_chat.attributes["gen_ai.response.time_to_first_chunk"], 0.25)
        self.assertEqual(second_chat.attributes["gen_ai.usage.input_tokens"], 110)

        self.assertEqual(tool.kind, "internal")
        expected_tool = {
            "gen_ai.operation.name": "execute_tool",
            "gen_ai.tool.name": "lookup_order",
            "gen_ai.tool.call.id": "c1",
            "gen_ai.tool.type": "function",
            "gen_ai.agent.name": "support",
        }
        self.assertEqual({key: tool.attributes.get(key) for key in expected_tool}, expected_tool)
        # Times are your clock's readings in nanoseconds since the epoch. The clock reads once
        # per event, 250 ms apart: the run starts at its first reading, and the first chat span
        # runs from its step's start (+250 ms) to the step's usage (+500 ms).
        nanoseconds = start * 1_000_000
        self.assertEqual(run.start, nanoseconds)
        self.assertEqual(first_chat.start, nanoseconds + 250_000_000)
        self.assertEqual(first_chat.end, nanoseconds + 500_000_000)
        self.assertEqual(GEN_AI_SEMCONV, "v0.1.0")  # the conventions' version these follow

    async def test_parent_and_estimate(self) -> None:
        """given my request span as parent and a model that reports no usage, when the traced
        run ends, then the agent span is a child of my span and the chat span holds no token
        count, since the count is an estimate
        """
        tracer = RecordingTracer()
        agent = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Hello."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ]
                ],
                id="local",  # an id without ':' is both the provider and the model
            ),
            budget=Budget(max_steps=1),
        )

        # lugos never reads an active context: pass the parent explicitly.
        request = tracer.start_span(
            "POST /chat", parent=None, kind="internal", attributes={}, start_time=0
        )
        traced = traced_agent(agent, tracer=tracer, parent=request)
        result = await traced.run("Hi").result
        request.end(1)

        self.assertIs(result.usage.estimated, True)
        run = tracer.one("invoke_agent support")
        chat = tracer.one("chat local")
        self.assertIs(run.parent, tracer.one("POST /chat"))
        self.assertEqual(run.trace_id, tracer.one("POST /chat").trace_id)
        self.assertEqual(chat.attributes["gen_ai.provider.name"], "local")
        self.assertEqual(chat.attributes["gen_ai.request.model"], "local")
        self.assertNotIn("gen_ai.usage.input_tokens", chat.attributes)
        self.assertNotIn("gen_ai.usage.output_tokens", chat.attributes)
        # The run's totals still count the estimate.
        self.assertEqual(run.attributes["gen_ai.usage.input_tokens"], result.usage.input_tokens)

    async def test_inner_agent(self) -> None:
        """given an agent wrapped with tracedAgent, when the application runs the inner agent
        instead, then no span is recorded, even with a tracer provider registered globally
        """
        tracer = RecordingTracer()
        agent = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Hello."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                    [
                        TextDeltaPart(delta="Hello."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            budget=Budget(max_steps=1),
        )
        traced = traced_agent(agent, tracer=tracer)
        await agent.run("Hi").result  # the mistake: the inner agent, not `traced`
        self.assertEqual(tracer.spans, [])

        await traced.run("Hi").result
        self.assertEqual(
            [span.name for span in tracer.ended], ["chat model", "invoke_agent support"]
        )
