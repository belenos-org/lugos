# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/stream-a-run-to-a-client.test.ts
"""Stream a run to a client.

Task: send a run's events to a client (a browser, a log, a queue) as JSON lines, and rebuild the
run's result on the other side with result_from_events, the same fold run.result uses.
Guide: docs/guides/core.md, "The steps" (5 and 6).
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Sequence

from lugos.core import (
    AbortSignal,
    AgentEvent,
    ApprovalRequest,
    AssistantMessage,
    Budget,
    Decision,
    FinishPart,
    FinishReason,
    Interrupted,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunResult,
    RunStarted,
    SerializableError,
    SerializedRunState,
    StepContext,
    TextDelta,
    TextDeltaPart,
    TextPart,
    Usage,
    UsageReported,
    define_agent,
    event_from_json,
    event_to_json,
    random_ids,
    result_from_events,
)
from lugos.testing import OfflineAsyncTestCase

UUID = r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"


class ScriptedModel:
    """A model port whose model calls each play the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns."""
        self.id = "test:scripted"
        self._turns = turns
        self._calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next scripted turn."""
        self._calls += 1
        if self._calls > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {self._calls}")
        for part in self._turns[self._calls - 1]:
            yield part


def reply(deltas: Sequence[str], output_tokens: int) -> list[ModelStreamPart]:
    """Return a text reply streamed in the given deltas."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=10, output_tokens=output_tokens)
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage))
    return parts


async def types(events: AsyncIterable[AgentEvent]) -> list[str]:
    """Return each event's type, and the text of each `text.delta`."""
    seen: list[str] = []
    async for event in events:
        seen.append(
            f"text:{event.delta}"
            if isinstance(event, TextDelta)
            else str(event_to_json(event)["type"])
        )
    return seen


class StreamARunToAClientTest(OfflineAsyncTestCase):
    """Stream a run to a client."""

    async def test_json_lines(self) -> None:
        """given a run, when its events are sent as JSON lines, then the client rebuilds the same
        result with resultFromEvents
        """
        agent = define_agent(
            name="poet",
            model=ScriptedModel([reply(["Roses ", "are ", "red."], 6)]),
            budget=Budget(max_steps=1),
        )
        run = agent.run("A short poem, please.")

        # Server side: every event is plain JSON data.
        lines = [json.dumps(event_to_json(event)) async for event in run]
        # Client side: parse the lines back into events and fold them.
        received = [event_from_json(json.loads(line)) for line in lines]
        rebuilt = result_from_events(received)

        self.assertEqual(rebuilt, await run.result)
        self.assertEqual(
            rebuilt,
            RunResult(
                output="Roses are red.",
                stop_reason="end",
                usage=Usage(input_tokens=10, output_tokens=6),
            ),
        )
        self.assertEqual(
            [event.delta for event in received if isinstance(event, TextDelta)],
            ["Roses ", "are ", "red."],
        )

    async def test_fold(self) -> None:
        """given events of several model calls, an interrupt and a run.error, when they are
        folded, then usage is summed, the interrupt state is kept and the error is the result’s
        error
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        request = ApprovalRequest(request_id="req-1", reason="publish needs approval")
        state = SerializedRunState(
            run_id="run-1",
            agent="poet",
            messages=(),
            step=1,
            usage=Usage(input_tokens=10, output_tokens=2),
            pending_tool_calls=(),
            tool_results=(),
            approvals=(request,),
        )
        interrupted = result_from_events(
            [
                RunStarted(run_id="run-1", agent="poet"),
                UsageReported(usage=Usage(input_tokens=10, output_tokens=2)),
                UsageReported(usage=Usage(input_tokens=20, output_tokens=3, estimated=True)),
                Interrupted(request=request, state=state),
                RunFinished(stop_reason="interrupted"),
            ]
        )
        self.assertEqual(
            interrupted,
            RunResult(
                usage=Usage(input_tokens=30, output_tokens=5, estimated=True),
                stop_reason="interrupted",
                state=state,
            ),
        )

        error = SerializableError(name="LugosError", message="reply cut", code="model_incomplete")
        failed = result_from_events(
            [
                UsageReported(usage=Usage(input_tokens=4, output_tokens=1)),
                RunFailed(error=error),
            ]
        )
        self.assertEqual(
            failed, RunResult(usage=Usage(input_tokens=4, output_tokens=1), error=error)
        )

    async def test_held_text(self) -> None:
        """given streamText: 'held' and a reply in three deltas, when it runs, then the client
        gets the reply's text as one text.delta, after the model call is charged and after
        afterModel let it through
        """
        reviewed: list[str] = []

        def after_model(ctx: StepContext, message: AssistantMessage) -> Decision:
            reviewed.append(
                "".join(part.text if isinstance(part, TextPart) else "" for part in message.content)
            )
            return Proceed()

        held = define_agent(
            name="careful",
            model=ScriptedModel([reply(["Roses ", "are ", "red."], 6)]),
            middleware=[Middleware(after_model=after_model)],
            stream_text="held",
            budget=Budget(max_steps=1),
        )
        live = define_agent(
            name="eager",
            model=ScriptedModel([reply(["Roses ", "are ", "red."], 6)]),
            budget=Budget(max_steps=1),
        )

        self.assertEqual(
            await types(held.run("A poem.")),
            ["run.started", "step.started", "usage", "text:Roses are red.", "run.finished"],
        )
        self.assertEqual(reviewed, ["Roses are red."])
        self.assertEqual(
            await types(live.run("A poem.")),
            [
                "run.started",
                "step.started",
                "text:Roses ",
                "text:are ",
                "text:red.",
                "usage",
                "run.finished",
            ],
        )

    async def test_random_run_ids(self) -> None:
        """given an agent without ids, when it runs, then each run.started a client receives
        carries a run id from randomIds: a random UUID
        """
        self.assertRegex(random_ids.next(), UUID)
        self.assertNotEqual(random_ids.next(), random_ids.next())

        model = ScriptedModel([reply(["Hello."], 2), reply(["Hello again."], 2)])
        agent = define_agent(name="greeter", model=model, budget=Budget(max_steps=1))
        run_ids: list[str] = []
        for input in ("Hi", "Hi again"):
            async for event in agent.run(input):
                if isinstance(event, RunStarted):
                    run_ids.append(event.run_id)
        self.assertRegex(run_ids[0], UUID)
        self.assertRegex(run_ids[1], UUID)
        self.assertNotEqual(run_ids[0], run_ids[1])
