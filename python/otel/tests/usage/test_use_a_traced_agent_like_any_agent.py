# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts
"""Task: use the traced agent wherever an agent goes.

Iterate its events, await only its result, stop it, cancel it, serve it over AG-UI. The traced
agent re-yields every event unchanged; this page proves it and shows what happens to the spans when
a consumer stops. A traced agent goes wherever an agent goes: `agui_handler`, `agui_router`,
`scored_agent` and `agent_tool` take any `RunnableAgent`.
"""

import json
from collections.abc import AsyncGenerator
from contextlib import aclosing

from lugos.ag_ui import AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    Approvals,
    Budget,
    Conversation,
    FinishPart,
    FinishReason,
    HttpRequest,
    JsonValue,
    LugosError,
    ModelPort,
    ObjectDelta,
    ReportedUsage,
    RunFinished,
    RunHandle,
    RunInput,
    RunStarted,
    SavePort,
    SerializedRunState,
    StepStarted,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResultReported,
    Usage,
    UsageReported,
    define_agent,
)
from lugos.otel import TraceableAgent, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.recording import RecordingTracer

LOOKUP: Tool[object] = Tool(
    name="lookup",
    description="Look up an order.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: {"status": "shipped"},
)


def support() -> Agent:
    """Return a fresh agent that calls a tool, then answers in three text chunks."""
    return define_agent(
        name="support",
        model=fake_model(
            [
                [
                    TextDeltaPart(delta="Looking."),
                    ToolCall(call_id="c1", name="lookup", input="{}"),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
                [
                    TextDeltaPart(delta="The "),
                    TextDeltaPart(delta="answer"),
                    TextDeltaPart(delta="."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=20, output_tokens=5),
                    ),
                ],
            ]
        ),
        tools=[LOOKUP],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0),  # a fixed clock and sequential ids make two runs comparable
        ids=sequential_ids("run-"),
    )


def shape(tracer: RecordingTracer) -> list[JsonValue]:
    """Return the spans as data, ids aside."""
    return [
        {
            "name": span.name,
            "kind": span.kind,
            "child": span.parent is not None,
            "attributes": dict(span.attributes),
            "status": span.status,
            "times": [span.start, span.end],
        }
        for span in tracer.spans
    ]


class Forecast:
    """A hand-written agent that wraps a service streaming a JSON object."""

    name = "forecast"

    def __init__(self, events: list[AgentEvent]) -> None:
        """Keep the events its runs emit."""
        self._events = events

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Emit the events."""

        async def stream() -> AsyncGenerator[AgentEvent, None]:
            for event in self._events:
                yield event

        return RunHandle(stream(), lambda: None)


class UseATracedAgentLikeAnyAgentTest(OfflineAsyncTestCase):
    """Use a traced agent like any agent."""

    async def test_like_any_agent(self) -> None:
        """FR-OT5: given a run traced and untraced, a traced run broken out of early, one only
        awaited and one served over AG-UI, when they run, then traced events and results equal
        untraced ones, the broken run ends aborted with its spans ended, and the awaited and
        served runs export all their spans
        """
        tracer = RecordingTracer()

        # Traced and untraced: the same events and the same result.
        plain = support().run("Go")
        plain_events = [event async for event in plain]
        traced = traced_agent(support(), tracer=tracer).run("Go")
        traced_events = [event async for event in traced]
        self.assertEqual(traced_events, plain_events)
        self.assertEqual(await traced.result, await plain.result)
        self.assertEqual(len(tracer.ended), 4)

        # Leaving the events early aborts the run, and every span still ends. In Python, leaving
        # an `async for` does not close the iterator: `aclosing` does.
        broken_tracer = RecordingTracer()
        broken = traced_agent(support(), tracer=broken_tracer).run("Go")
        async with aclosing(aiter(broken)) as events:
            async for event in events:
                if isinstance(event, TextDelta):
                    break
        self.assertEqual((await broken.result).stop_reason, "aborted")
        run = broken_tracer.one("invoke_agent support")
        self.assertEqual(run.attributes["lugos.stop_reason"], "aborted")
        self.assertEqual(len(broken_tracer.named("chat model")), 1)
        self.assertEqual(len(broken_tracer.ended), len(broken_tracer.spans))

        # A caller that only awaits `result` gets the same spans as one that iterates.
        iterating, awaiting = RecordingTracer(), RecordingTracer()
        iterated = traced_agent(support(), tracer=iterating, clock=fixed_clock(5_000, 10)).run("Go")
        async for _event in iterated:
            pass  # read every event
        result_only = traced_agent(support(), tracer=awaiting, clock=fixed_clock(5_000, 10)).run(
            "Go"
        )
        self.assertEqual(await result_only.result, await iterated.result)
        self.assertEqual(shape(awaiting), shape(iterating))
        self.assertEqual(len(awaiting.ended), 4)

        # Served by the AG-UI handler, read frame by frame in process (no socket).
        serving = RecordingTracer()

        def go(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Go")

        handler = agui_handler(agent=traced_agent(support(), tracer=serving), start=go)
        body: dict[str, JsonValue] = {"threadId": "t1", "runId": "r1", "messages": []}
        response = await handler(
            HttpRequest(
                url="http://support.test/agents/support/runs",
                method="POST",
                headers={"content-type": "application/json"},
                body=json.dumps(body).encode(),
            ),
            AbortController().signal,
        )
        text = b"".join([chunk async for chunk in response.body]).decode()
        frames = [json.loads(frame[len("data: ") :]) for frame in text.strip().split("\n\n")]
        self.assertEqual(frames[-1]["type"], "RUN_FINISHED")
        self.assertEqual(
            sorted(span.name for span in serving.spans),
            ["chat model", "chat model", "execute_tool lookup", "invoke_agent support"],
        )
        self.assertEqual(len(serving.ended), len(serving.spans))

    async def test_hand_written_agent(self) -> None:
        """given a hand-written agent whose step streams a structured object as object.delta
        events, when it is traced, then its events and result pass unchanged and the chat span
        records gen_ai.response.time_to_first_chunk at the first object.delta
        """
        tracer = RecordingTracer()
        # Any agent can be traced, such as one that wraps a service streaming a JSON object.
        events: list[AgentEvent] = [
            RunStarted(run_id="run-1", agent="forecast", model="local:small"),
            StepStarted(step=1),
            ObjectDelta(message_id="m1", partial={"city": "Lyon"}),
            ObjectDelta(message_id="m1", partial={"city": "Lyon", "celsius": 4}),
            UsageReported(usage=Usage(input_tokens=12, output_tokens=6)),
            RunFinished(stop_reason="end", output={"city": "Lyon", "celsius": 4}),
        ]
        forecast: TraceableAgent = Forecast(events)
        # The clock reads 5000 ms at the step's start, then 10 ms more at each event.
        traced = traced_agent(forecast, tracer=tracer, clock=fixed_clock(4_990, 10))

        run = traced.run("Weather in Lyon?")
        seen = [event async for event in run]

        self.assertEqual(seen, events)
        self.assertEqual((await run.result).output, {"city": "Lyon", "celsius": 4})
        chat = tracer.one("chat small")
        self.assertEqual(chat.attributes["gen_ai.response.time_to_first_chunk"], 0.01)

    async def test_abort_and_consumers(self) -> None:
        """given a traced run started with the caller's abort signal, when the caller aborts it,
        or breaks out of its events, then the run ends aborted and its spans end; reading its
        events twice throws run_consumed, and reading result while iterating leaves every event
        to the iterator
        """
        tracer = RecordingTracer()

        # The caller's signal still cancels the run through the traced agent.
        controller = AbortController()
        cancelled = traced_agent(support(), tracer=tracer).run("Go", signal=controller.signal)
        async for event in cancelled:
            if isinstance(event, ToolResultReported):
                controller.abort()
        self.assertEqual((await cancelled.result).stop_reason, "aborted")
        run = tracer.one("invoke_agent support")
        self.assertEqual(run.attributes["lugos.stop_reason"], "aborted")

        # Leaving the events aborts the run even when the caller passed a signal of its own.
        kept = AbortController()
        broken_tracer = RecordingTracer()
        broken = traced_agent(support(), tracer=broken_tracer).run("Go", signal=kept.signal)
        async with aclosing(aiter(broken)) as events:
            async for event in events:
                if isinstance(event, TextDelta):
                    break
        self.assertEqual((await broken.result).stop_reason, "aborted")
        self.assertFalse(kept.signal.aborted)  # the caller's own signal is left alone
        self.assertEqual(len(broken_tracer.ended), len(broken_tracer.spans))

        # A run handle's events can be read once, like any run handle.
        once = traced_agent(support(), tracer=tracer).run("Go")
        async for _event in once:
            pass  # read every event
        with self.assertRaises(LugosError) as raised:
            async for _event in once:
                pass  # never reached
        self.assertEqual(raised.exception.code, "run_consumed")

        # Reading `result` while iterating, as with any run handle: the iterator still gets
        # every event, and `result` settles once the events are read.
        plain = support().run("Go")
        plain_events = [event async for event in plain]
        both = traced_agent(support(), tracer=tracer).run("Go")
        seen: list[AgentEvent] = []
        early = None
        async for event in both:
            seen.append(event)
            early = early or both.result
        self.assertEqual(seen, plain_events)
        assert early is not None
        self.assertEqual(await early, await plain.result)
