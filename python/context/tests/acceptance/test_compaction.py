# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/acceptance/compaction.test.ts
"""FR-CTX12 to FR-CTX14 (plan.md, M13; ADR 0016, section 7).

Compaction replaces the head of the planned messages, cut by whole chunks of steps, with the
caller's summary in a user message, keeps every tool call with its result, removes provider data
from the tail, memoises summaries and hands the summarizer's usage to the caller.
"""

import json
from collections.abc import Awaitable, Callable, MutableMapping, Sequence
from dataclasses import dataclass, field

from lugos.context import CompactionView, Summary, compaction
from lugos.core import (
    AbortController,
    AgentEvent,
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    LugosConfigError,
    LugosError,
    Message,
    ModelRequest,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    ProviderDataPart,
    ReportedUsage,
    RunResult,
    RunStarted,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
    json_text,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, seeded_random

Summarize = Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]]
OnUsage = Callable[[ReportedUsage, PrepareContext], object]


def _lookup(input: object, _ctx: ToolContext) -> object:
    return f"record {json.dumps(input, separators=(',', ':'))}"


LOOKUP = Tool[object](
    name="lookup",
    description="Looks up a record.",
    input_schema={"type": "object"},
    effect="read",
    execute=_lookup,
)


def step(n: int) -> list[ModelStreamPart]:
    """Step `n` of a script: a reasoning record, then one tool call."""
    return [
        ProviderDataPart(source="test", data={"thought": f"step {n}"}),
        ToolCall(call_id=f"c{n}", name="lookup", input=json_text({"n": n})),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=10, output_tokens=2),
        ),
    ]


ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Found it."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=10, output_tokens=2),
    ),
]


def script(steps: int) -> list[list[ModelStreamPart]]:
    """Return `steps - 1` tool steps, then the final answer."""
    return [*(step(i + 1) for i in range(steps - 1)), ANSWER]


def assistants(messages: Sequence[Message]) -> int:
    """Count the assistant messages."""
    return sum(1 for message in messages if isinstance(message, AssistantMessage))


def without_provider_data(message: Message) -> Message:
    """Return an assistant message without its provider data; any other message unchanged."""
    if not isinstance(message, AssistantMessage):
        return message
    kept = tuple(part for part in message.content if not isinstance(part, ProviderDataPart))
    return AssistantMessage(content=kept)


def always(_view: CompactionView) -> bool:
    """Hold always: the trigger of most tests."""
    return True


async def plain(_head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
    """Return the summary `summary`."""
    return Summary(text="summary")


@dataclass
class Options:
    """The options a test overrides; the others are the reference's defaults."""

    trigger: Callable[[CompactionView], bool] = always
    summarize: Summarize = plain
    keep_steps: int = 2
    chunk_steps: int = 3
    namespace: str | None = None
    on_usage: OnUsage | None = None


@dataclass
class Run:
    """The requests the model received, the events and the result of one run."""

    requests: Sequence[ModelRequest]
    events: list[AgentEvent] = field(default_factory=lambda: [])
    result: RunResult = field(default_factory=RunResult)


async def run(steps: int, memo: MutableMapping[str, str] | None, options: Options) -> Run:
    """Make a run of `steps` steps, with compaction over `memo` unless it is None."""
    model = fake_model(script(steps))
    middleware = (
        []
        if memo is None
        else [
            compaction(
                trigger=options.trigger,
                summarize=options.summarize,
                keep_steps=options.keep_steps,
                chunk_steps=options.chunk_steps,
                memo=memo,
                namespace=options.namespace,
                on_usage=options.on_usage,
            )
        ]
    )
    agent = define_agent(
        name="researcher",
        instructions="Find the record.",
        model=model,
        tools=[LOOKUP],
        middleware=middleware,
        budget=Budget(max_steps=steps),
    )
    handle = agent.run("Find the order.")
    events = [event async for event in handle]
    return Run(requests=model.requests, events=events, result=await handle.result)


def summary(text: str) -> Message:
    """Return the user message holding `text`."""
    return UserMessage(content=(TextPart(text=text),))


class CompactionTest(OfflineAsyncTestCase):
    """compaction."""

    async def test_cut_by_chunks(self) -> None:
        """FR-CTX12: given compaction with a trigger false for 4 steps then true, keepSteps 2,
        chunkSteps 3, a counting summarize and a Map memo, assistant messages carrying provider
        data, then two namespaces sharing one memo, when a run of 10 steps is made and then a
        second run with the same memo and transcript, then the requests are unchanged while the
        trigger is false or the head is empty, then [system, summary, …tail] with the head cut at
        floor((S − 2) / 3) × 3 units, no provider data in the tail, the summarizer called only
        when the head grows, the prefix identical between moves, no summarizer call in the second
        run, and one summary per namespace
        """  # noqa: RUF002 (the reference title's characters, verbatim)
        baseline = (await run(10, None, Options())).requests
        heads: list[tuple[Message, ...]] = []
        memo: dict[str, str] = {}

        async def counting(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            heads.append(head)
            return Summary(text=f"summary {len(heads)}")

        options = Options(trigger=lambda view: assistants(view.messages) >= 4, summarize=counting)
        out = await run(10, memo, options)
        self.assertEqual(out.result.stop_reason, "end")
        self.assertEqual(len(out.requests), 10)

        for index, request in enumerate(out.requests):
            planned = baseline[index].messages
            units = assistants(planned)
            head = (units - 2) // 3 * 3
            if units < 4 or head <= 0:
                self.assertEqual(request.messages, planned, f"request {index + 1}")
                continue
            starts = [
                at for at, message in enumerate(planned) if isinstance(message, AssistantMessage)
            ]
            cut = starts[head]
            text = "summary 1" if head == 3 else "summary 2"
            expected = [planned[0], summary(text), *map(without_provider_data, planned[cut:])]
            self.assertEqual(list(request.messages), expected, f"request {index + 1}")
            self.assertEqual(request.tools, baseline[index].tools)
        # The summarizer receives the head without the system message, and runs when it grows.
        self.assertEqual([len(head) for head in heads], [7, 13])
        self.assertEqual(heads[0][0], summary("Find the order."))
        self.assertFalse(any(isinstance(m, SystemMessage) for head in heads for m in head))
        # Between two moves of the cut, each request starts with the previous one.
        for index in (6, 7, 9):
            previous = out.requests[index - 1].messages
            self.assertEqual(out.requests[index].messages[: len(previous)], previous)

        # The same transcript with the same memo calls no summarizer.
        again = await run(10, memo, options)
        self.assertEqual(len(heads), 2)
        self.assertEqual(
            [request.messages for request in again.requests],
            [request.messages for request in out.requests],
        )

        # Two namespaces sharing one memo get their own summaries.
        shared: dict[str, str] = {}

        def named(namespace: str) -> Options:
            async def summarize(_head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
                return Summary(text=f"{namespace} summary")

            return Options(namespace=namespace, summarize=summarize)

        first = await run(6, shared, named("tickets"))
        second = await run(6, shared, named("orders"))
        self.assertEqual(first.requests[5].messages[1], summary("tickets summary"))
        self.assertEqual(second.requests[5].messages[1], summary("orders summary"))
        self.assertEqual(len(shared), 2)

    async def test_tool_calls_kept_with_results(self) -> None:
        """FR-CTX13: given 200 transcripts generated with seededRandom(1314), with zero to four
        tool calls per step, provider data, guide feedback and conversation history, and random
        keepSteps and chunkSteps, when compaction prepares each with a trigger always true, then
        every tool call has its result after it and every result follows its call, the summary is
        a user message right after the system message, no later message holds provider data, and
        the last assistant message equals the transcript’s without its provider data
        """  # noqa: RUF002 (the reference title's characters, verbatim)
        random = seeded_random(1314)
        for index in range(200):
            keep_steps = random.int(1, 4)
            chunk_steps = random.int(1, 4)
            messages: list[Message] = [SystemMessage(content="Be brief.")]
            for turn in range(random.int(0, 2), 0, -1):
                messages.append(summary(f"history question {turn}"))
                messages.append(AssistantMessage(content=(TextPart(text=f"answer {turn}"),)))
            messages.append(summary("The task."))
            steps = keep_steps + chunk_steps + random.int(0, 5)
            for n in range(steps):
                calls = random.int(0, 4)
                content: list[ProviderDataPart | TextPart | ToolCall] = []
                if random.next() < 0.7:
                    content.append(ProviderDataPart(source="p", data={"step": n}))
                if calls == 0 or random.next() < 0.5:
                    content.append(TextPart(text=f"step {n}"))
                for call in range(calls):
                    content.append(ToolCall(call_id=f"{n}.{call}", name="t", input="{}"))
                messages.append(AssistantMessage(content=tuple(content)))
                if calls > 0:
                    results = tuple(
                        ToolResult(
                            call_id=f"{n}.{call}",
                            name="t",
                            kind="value",
                            output=f"result {n}.{call}",
                        )
                        for call in range(calls)
                    )
                    messages.append(ToolMessage(content=results))
                if random.next() < 0.2:
                    messages.append(summary(f"guide {n}"))

            async def summarize(
                _head: tuple[Message, ...], _ctx: PrepareContext, index: int = index
            ) -> Summary:
                return Summary(text=f"summary {index}")

            middleware = compaction(
                trigger=always,
                summarize=summarize,
                keep_steps=keep_steps,
                chunk_steps=chunk_steps,
                memo={},
            )
            ctx = PrepareContext(
                run_id=f"run-{index}",
                step=steps + 1,
                messages=tuple(messages),
                usage=Usage(input_tokens=0, output_tokens=0),
                context=None,
                signal=AbortController().signal,
            )
            hook = middleware.prepare_model
            assert hook is not None
            prepared = hook(ctx, PreparedRequest(messages=tuple(messages), tools=()))
            sent = (prepared if isinstance(prepared, PreparedRequest) else await prepared).messages
            where = f"case {index} (keepSteps {keep_steps}, chunkSteps {chunk_steps})"

            called: dict[str, int] = {}
            answered: dict[str, int] = {}
            for at, message in enumerate(sent):
                if isinstance(message, SystemMessage):
                    continue
                for part in message.content:
                    if isinstance(part, ToolCall):
                        called[part.call_id] = at
                    if isinstance(part, ToolResult):
                        answered[part.call_id] = at
            for call_id, at in called.items():
                self.assertGreater(answered.get(call_id, -1), at, where)
            for call_id, at in answered.items():
                self.assertLess(called.get(call_id, at), at, where)
            self.assertEqual(sent[0], messages[0], where)
            self.assertEqual(sent[1], summary(f"summary {index}"), where)
            later = [
                part
                for message in sent[2:]
                if not isinstance(message, SystemMessage)
                for part in message.content
            ]
            self.assertFalse(any(isinstance(part, ProviderDataPart) for part in later), where)

            def last(listed: Sequence[Message]) -> Message | None:
                found = [m for m in listed if isinstance(m, AssistantMessage)]
                return found[-1] if found else None

            original = last(messages)
            self.assertEqual(last(sent), original and without_provider_data(original), where)

    async def test_usage_and_failures(self) -> None:
        """FR-CTX14: given a summarize that returns usage with an onUsage, the same without
        onUsage, a memo hit, a summarize that throws, and keepSteps 0, chunkSteps 1.5 or no memo,
        when each runs or is built, then onUsage receives the usage once with that step's hook
        context and no usage event or RunResult.usage carries it, the run is unchanged without
        onUsage, a memo hit calls neither, the throw ends the run with its error, and the invalid
        options throw LugosConfigError
        """
        reported: list[tuple[ReportedUsage, int, str]] = []
        summarized_at: list[tuple[int, str]] = []
        memo: dict[str, str] = {}

        async def summarize(_head: tuple[Message, ...], ctx: PrepareContext) -> Summary:
            summarized_at.append((ctx.step, ctx.run_id))
            return Summary(text="summary", usage=ReportedUsage(input_tokens=50, output_tokens=10))

        def on_usage(usage: ReportedUsage, ctx: PrepareContext) -> None:
            reported.append((usage, ctx.step, ctx.run_id))

        def options(on_usage: OnUsage | None = None) -> Options:
            return Options(keep_steps=1, chunk_steps=1, summarize=summarize, on_usage=on_usage)

        counted = await run(3, memo, options(on_usage))
        started = [event.run_id for event in counted.events if isinstance(event, RunStarted)]
        self.assertEqual(
            reported, [(ReportedUsage(input_tokens=50, output_tokens=10), 3, started[0])]
        )
        charged = [event.usage for event in counted.events if isinstance(event, UsageReported)]
        self.assertEqual(charged, [Usage(input_tokens=10, output_tokens=2)] * 3)
        self.assertEqual(counted.result.usage, Usage(input_tokens=30, output_tokens=6))
        # The summarizer receives the hook context of that step too.
        self.assertEqual(summarized_at, [(3, reported[0][2])])

        # Without on_usage, the run is the same.
        silent = await run(3, {}, options())

        def strip(requests: Sequence[ModelRequest]) -> list[PreparedRequest]:
            return [PreparedRequest(messages=r.messages, tools=r.tools) for r in requests]

        self.assertEqual(strip(silent.requests), strip(counted.requests))
        self.assertEqual(silent.result, counted.result)
        self.assertEqual(len(summarized_at), 2)

        # A memo hit calls neither the summarizer nor on_usage.
        await run(3, memo, options(on_usage))
        self.assertEqual(len(summarized_at), 2)
        self.assertEqual(len(reported), 1)

        # A summarizer that throws ends the run with its error.
        async def failing(_head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            raise LugosError("summary_failed", "the summarizer is down")

        failed = await run(3, {}, Options(keep_steps=1, chunk_steps=1, summarize=failing))
        assert failed.result.error is not None
        self.assertEqual(failed.result.error.code, "summary_failed")
        self.assertIsNone(failed.result.stop_reason)

        def build(
            keep_steps: int = 2, chunk_steps: int = 3, memo: dict[str, str] | None = None
        ) -> None:
            compaction(
                trigger=always,
                summarize=plain,
                keep_steps=keep_steps,
                chunk_steps=chunk_steps,
                memo={} if memo is None else memo,
            )

        build()
        with self.assertRaises(LugosConfigError):
            build(keep_steps=0)
        # What a caller without a type checker could pass: a float, and no memo.
        with self.assertRaises(LugosConfigError):
            build(chunk_steps=json.loads("1.5"))
        no_memo: dict[str, str] = json.loads("null")
        with self.assertRaises(LugosConfigError):
            compaction(trigger=always, summarize=plain, keep_steps=2, chunk_steps=3, memo=no_memo)
