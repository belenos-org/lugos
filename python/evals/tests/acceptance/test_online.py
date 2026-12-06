# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/online.test.ts
"""Online scoring (ADR 0014, section 9): FR-EVL17 to FR-EVL21.

Closing an iteration early is `aclose()` in Python (`contextlib.aclosing`), where the reference's
`break` closes it.
"""

import asyncio
import gc
from collections.abc import AsyncIterable, Awaitable, Sequence
from contextlib import aclosing

from lugos.core import (
    Agent,
    AgentEvent,
    Approved,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    Interrupted,
    ModelStreamPart,
    ReportedUsage,
    RunFailed,
    RunResult,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.evals import (
    EvalCase,
    Feedback,
    FeedbackLink,
    Scored,
    ScoredAgent,
    Scorer,
    ScoreResult,
    ScorerInput,
    define_scorer,
    scored_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


def say(text: str) -> list[ModelStreamPart]:
    """Return a turn answering `text`."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


def help_desk(
    script: Sequence[Sequence[ModelStreamPart]], tools: Sequence[Tool[object]] = ()
) -> Agent:
    """Return the help-desk agent on a scripted model."""
    return define_agent(
        name="help-desk",
        model=fake_model(script),
        tools=tools,
        budget=Budget(max_steps=3),
        clock=fixed_clock(0),
        ids=sequential_ids("run-"),
    )


async def consume(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


async def tick() -> None:
    """Let the event loop run the tasks that are ready."""
    for _ in range(10):
        await asyncio.sleep(0)


def never(input: ScorerInput[EvalCase]) -> Awaitable[ScoreResult]:
    """Return a scoring that never settles."""
    return asyncio.get_running_loop().create_future()


def recording(seen: list[ScorerInput[EvalCase]]) -> Scorer[EvalCase]:
    """Return a scorer that records what it receives and scores 1."""

    def score(input: ScorerInput[EvalCase]) -> ScoreResult:
        seen.append(input)
        return Scored(score=1)

    return define_scorer(name="seen", score=score)


def nothing(records: Sequence[Feedback]) -> None:
    """Drop the records."""


class PassThroughTest(OfflineAsyncTestCase):
    """FR-EVL17."""

    async def test_events_unchanged(self) -> None:
        """FR-EVL17: given scoredAgent and the bare agent with the same ids and script, and a
        scorer that never settles, when a run is consumed, then the events are deep-equal and
        the stream ends while the scoring is still pending
        """
        bare = await consume(help_desk([say("Within 14 days.")]).run("When are refunds paid?"))
        pending = scored_agent(
            help_desk([say("Within 14 days.")]),
            scorers=[Scorer(name="slow", score=never)],
            sample=lambda run: True,
            sink=nothing,
            clock=fixed_clock(0),
        )

        scored = await consume(pending.run("When are refunds paid?"))
        flushing = asyncio.ensure_future(pending.flush())
        await tick()

        self.assertEqual(scored, bare)
        self.assertFalse(flushing.done())
        flushing.cancel()


class FailuresTest(OfflineAsyncTestCase):
    """FR-EVL18."""

    async def test_failures_go_to_on_error(self) -> None:
        """FR-EVL18: given a raw scorer that throws synchronously, a rejecting sink, a throwing
        sample and a throwing onError, when runs are consumed, then no run fails, no unhandled
        rejection is observed, onError receives each failure but its own, and flush resolves
        """
        unhandled: list[object] = []
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(lambda loop, context: unhandled.append(context))
        errors: list[BaseException] = []
        samples = 0

        def broken(input: ScorerInput[EvalCase]) -> Awaitable[ScoreResult]:
            raise RuntimeError("scorer broke")

        def sample(run: ScorerInput[EvalCase]) -> bool:
            nonlocal samples
            samples += 1
            if samples == 1:
                raise RuntimeError("sample broke")
            return True

        async def sink(records: Sequence[Feedback]) -> None:
            raise RuntimeError("sink broke")

        def on_error(error: BaseException) -> None:
            errors.append(error)
            raise RuntimeError("onError broke")

        agent = scored_agent(
            help_desk([say("a"), say("b")]),
            scorers=[Scorer(name="broken", score=broken)],
            sample=sample,
            sink=sink,
            clock=fixed_clock(0),
            on_error=on_error,
        )

        first = await agent.run("one").result
        second = await agent.run("two").result
        await agent.flush()
        await tick()
        gc.collect()
        await tick()

        self.assertEqual([first.stop_reason, second.stop_reason], ["end", "end"])
        self.assertEqual(
            [str(error) for error in errors], ["sample broke", "scorer broke", "sink broke"]
        )
        self.assertEqual(unhandled, [])


class QueueBoundTest(OfflineAsyncTestCase):
    """FR-EVL19."""

    async def test_full_queue_drops(self) -> None:
        """FR-EVL19: given maxPending 2 and 5 runs whose scorers are blocked, when the runs are
        consumed, then 3 are dropped and onDrop is called 3 times
        """
        dropped: list[str] = []
        agent = scored_agent(
            help_desk([say("1"), say("2"), say("3"), say("4"), say("5")]),
            scorers=[Scorer(name="blocked", score=never)],
            sample=lambda run: True,
            sink=nothing,
            clock=fixed_clock(0),
            max_pending=2,
            on_drop=dropped.append,
        )

        for index in range(5):
            await agent.run(f"question {index}").result

        self.assertEqual(len(dropped), 3)


class SampleTest(OfflineAsyncTestCase):
    """FR-EVL20."""

    async def test_unsampled_runs(self) -> None:
        """FR-EVL20: given sample returning false, when runs are consumed, then nothing is
        scored and the sink is never called
        """
        seen: list[ScorerInput[EvalCase]] = []
        sinks = 0

        def sink(records: Sequence[Feedback]) -> None:
            nonlocal sinks
            sinks += 1

        agent = scored_agent(
            help_desk([say("a"), say("b")]),
            scorers=[recording(seen)],
            sample=lambda run: False,
            sink=sink,
            clock=fixed_clock(0),
        )

        await agent.run("one").result
        await consume(agent.run("two"))
        await agent.flush()

        self.assertEqual(seen, [])
        self.assertEqual(sinks, 0)


def refund_tool() -> Tool[object]:
    """Return a refund tool that needs approval."""

    def execute(input: object, ctx: ToolContext) -> object:
        return {"refunded": True}

    return Tool(
        name="refund",
        description="Refund an order.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=execute,
    )


class EndsTest(OfflineAsyncTestCase):
    """FR-EVL21."""

    async def test_which_runs_are_scored(self) -> None:
        """FR-EVL21: given runs consumed through result, through an early break, ending in
        run.error, and a run interrupted then resumed, when scoredAgent scores them, then result
        and run.error runs are scored, the broken one is not, the interrupted one once when its
        resume ends, and scorers receive case { id: runId }
        """
        seen: list[ScorerInput[EvalCase]] = []
        sunk: list[list[Feedback]] = []

        def make(
            script: Sequence[Sequence[ModelStreamPart]], tools: Sequence[Tool[object]] = ()
        ) -> ScoredAgent:
            return scored_agent(
                help_desk(script, tools),
                scorers=[recording(seen)],
                sample=lambda run: True,
                sink=lambda records: sunk.append(list(records)),
                clock=fixed_clock(7),
                link=lambda run_id: FeedbackLink(response_id=f"resp-{run_id}"),
            )

        via_result = make([say("Within 14 days.")])
        await via_result.run("When are refunds paid?").result
        broken = make([say("A long answer.")])
        events = aiter(broken.run("Tell me everything."))
        async with aclosing(events):
            async for event in events:
                if isinstance(event, TextDelta):
                    break
        failing = make([[ErrorPart(error=RuntimeError("upstream down"), request_sent=True)]])
        await failing.run("Hello?").result
        await asyncio.gather(via_result.flush(), broken.flush(), failing.flush())

        self.assertEqual(
            [(input.case, input.result.stop_reason) for input in seen],
            [(EvalCase(id="run-1"), "end"), (EvalCase(id="run-1"), None)],
        )
        self.assertIsNotNone(seen[1].result.error)
        self.assertIsInstance(seen[1].events[-1], RunFailed)
        self.assertEqual(
            sunk[0],
            [Feedback(run_id="run-1", name="seen", at=7, value=1, response_id="resp-run-1")],
        )

        # Iterating the stream and then reading `result` scores the run once (judge finding 1).
        seen.clear()
        both = make([say("Within 14 days.")])
        handle = both.run("When are refunds paid?")
        await consume(handle)
        await handle.result
        await both.flush()
        self.assertEqual(len(seen), 1)
        early = make([say("Within 14 days.")])
        read = early.run("When are refunds paid?")
        held: list[Awaitable[RunResult]] = []
        events = aiter(read)
        async with aclosing(events):
            async for event in events:
                # `result` read during the iteration: closing then lets the run end, scored once.
                held.append(read.result)
                if isinstance(event, TextDelta):
                    break
        await held[0]
        await early.flush()
        self.assertEqual(len(seen), 2)

        seen.clear()
        script: list[list[ModelStreamPart]] = [
            [
                ToolCall(call_id="c1", name="refund", input='{"order":"A1"}'),
                FinishPart(finish_reason=FinishReason(unified="tool-calls")),
            ],
            say("Refunded."),
        ]
        approving = make(script, [refund_tool()])
        interrupted = await consume(approving.run("Refund order A1."))
        pause = next((e for e in interrupted if isinstance(e, Interrupted)), None)
        if pause is None:
            raise AssertionError("the run did not interrupt")
        await approving.flush()
        self.assertEqual(seen, [])

        resumed = make(script[1:], [refund_tool()])
        await resumed.run(
            None, resume=pause.state, approvals={pause.request.request_id: Approved()}
        ).result
        await resumed.flush()

        self.assertEqual(
            [(input.case, input.result.stop_reason) for input in seen],
            [(EvalCase(id="run-1"), "end")],
        )
