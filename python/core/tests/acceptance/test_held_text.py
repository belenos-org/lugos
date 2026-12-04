# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/held-text.test.ts
"""Held text (ADR 0007, section 2): no text reaches an event before `afterModel` decides."""

import asyncio
from collections.abc import AsyncIterator, Sequence
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    AssistantMessage,
    Budget,
    Decision,
    Deny,
    FinishPart,
    FinishReason,
    Guide,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    StepContext,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCalled,
    UsageReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool,
)

LOOK: Tool[object] = tool("look", lambda _input, _ctx: "seen")


def reply_calling(words: Sequence[str], call_id: str) -> list[ModelStreamPart]:
    """Return a reply streamed in three deltas that calls `look`, with reported usage."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in words]
    parts.append(ToolCall(call_id=call_id, name="look", input="{}"))
    parts.append(
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=9, output_tokens=3),
        )
    )
    return parts


def once(first: Decision) -> Middleware:
    """Return a middleware whose `afterModel` decides `first` on the first reply, then proceeds."""
    consulted = 0

    def after(_ctx: StepContext, _reply: AssistantMessage) -> Decision:
        nonlocal consulted
        consulted += 1
        return first if consulted == 1 else Proceed()

    return Middleware(after_model=after)


def agent_over(
    model: ModelPort,
    stream_text: Literal["live", "held"] | None = None,
    middleware: Sequence[Middleware] = (),
) -> Agent:
    """Return the holder agent over `model`."""
    return define_agent(
        name="holder",
        model=model,
        tools=[LOOK],
        budget=Budget(max_steps=4),
        clock=FixedClock(),
        ids=SequentialIds(),
        stream_text=stream_text,
        middleware=middleware,
    )


def deltas(events: Sequence[AgentEvent]) -> list[TextDelta]:
    """Return the text deltas of a run."""
    return [event for event in events if isinstance(event, TextDelta)]


def indexes_of(events: Sequence[AgentEvent], kind: type) -> list[int]:
    """Return the places of the events of one kind."""
    return [at for at, event in enumerate(events) if isinstance(event, kind)]


class StallingModel:
    """Streams one delta, aborts the run, then waits for its signal."""

    id = "test:stalling"

    def __init__(self, controller: AbortController) -> None:
        """Keep the controller to abort."""
        self._controller = controller

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield `Hel`, abort, then wait."""
        yield TextDeltaPart(delta="Hel")
        self._controller.abort()
        await signal.wait()
        await asyncio.get_running_loop().create_future()


class HeldTextTest(OfflineAsyncTestCase):
    """Held text."""

    async def test_held_reply(self) -> None:
        """FR-HT1: given streamText: 'held', a reply in three deltas calling a tool that
        afterModel guides, then a second reply in three deltas calling the tool, and the same
        agent with the default streamText, when it runs, then with 'held' no text.delta carries
        the first reply's text and the second reply's text comes as one text.delta with its
        messageId after its usage and before its tool.call; with the default each delta comes as
        it arrives, before its usage
        """
        script = [
            reply_calling(["Guided ", "reply ", "text."], "c1"),
            reply_calling(["Kept ", "reply ", "text."], "c2"),
            text_turn(["Done."]),
        ]

        def guide() -> Middleware:
            return once(Guide(feedback="Look again."))

        live = await collect(agent_over(ScriptedModel(script), middleware=[guide()]).run("Go."))
        live_usage = indexes_of(live, UsageReported)
        self.assertEqual(
            [event.delta for event in deltas(live)],
            ["Guided ", "reply ", "text.", "Kept ", "reply ", "text.", "Done."],
        )
        live_deltas = indexes_of(live, TextDelta)
        for at in live_deltas[:3]:
            self.assertLess(at, live_usage[0])
        for at in live_deltas[3:6]:
            self.assertGreater(at, live_usage[0])
            self.assertLess(at, live_usage[1])
        kept_id = deltas(live)[3].message_id
        self.assertNotEqual(kept_id, deltas(live)[0].message_id)

        held = await collect(agent_over(ScriptedModel(script), "held", [guide()]).run("Go."))
        held_deltas = deltas(held)
        self.assertFalse(any("Guided" in event.delta for event in held_deltas))
        kept = [event for event in held_deltas if "Kept" in event.delta]
        self.assertEqual(kept, [TextDelta(message_id=kept_id, delta="Kept reply text.")])
        at = held.index(kept[0])
        usage = indexes_of(held, UsageReported)
        self.assertGreater(at, usage[1])
        self.assertLess(at, indexes_of(held, ToolCalled)[0])
        self.assertLess(usage[0], usage[1])
        self.assertEqual(held[-1], RunFinished(stop_reason="end", output="Done."))

    async def test_nothing_held_is_emitted(self) -> None:
        """FR-HT2: given streamText: 'held', a reply that afterModel denies, a reply that ends
        with finish reason length and an abort during a text stream, when each runs, then no
        text.delta is emitted and the runs end with denied, run.error model_incomplete and aborted
        """
        denied = agent_over(
            ScriptedModel([text_turn(["No ", "way."])]), "held", [once(Deny(reason="refused"))]
        )
        denied_events = await collect(denied.run("Go."))
        self.assertEqual(deltas(denied_events), [])
        self.assertEqual(denied_events[-1], RunFinished(stop_reason="denied"))

        cut: list[ModelStreamPart] = [
            TextDeltaPart(delta="Cut "),
            TextDeltaPart(delta="short"),
            FinishPart(
                finish_reason=FinishReason(unified="length"),
                usage=ReportedUsage(input_tokens=9, output_tokens=3),
            ),
        ]
        incomplete_events = await collect(agent_over(ScriptedModel([cut]), "held").run("Go."))
        self.assertEqual(deltas(incomplete_events), [])
        last = incomplete_events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "model_incomplete")

        controller = AbortController()
        aborted = agent_over(StallingModel(controller), "held")
        aborted_events = await collect(aborted.run("Go.", signal=controller.signal))
        self.assertEqual(deltas(aborted_events), [])
        self.assertEqual(aborted_events[-1], RunFinished(stop_reason="aborted"))
