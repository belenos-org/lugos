# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/limit-the-tokens-of-a-run.test.ts
"""Limit the tokens of a run.

Task: bound what a run may consume: its steps and its input and output tokens, counted from the
usage each model call reports, and a caller's own quota applied in a before_model hook.
Guide: docs/guides/core.md, "The steps" (6) and "Failure cases" (budget). lugos counts tokens
and never computes money: a price is the caller's policy.
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    AbortSignal,
    AgentEvent,
    AssistantMessage,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    StepContext,
    SystemMessage,
    TextDeltaPart,
    TextFormat,
    TextPart,
    Tool,
    ToolCall,
    ToolSpec,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
    event_to_json,
    request_byte_length,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port that answers each model call with the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


echo = Tool[JsonValue](
    name="echo",
    description="Echo the input.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda input, ctx: input,
)


def tool_turn(usage: ReportedUsage | None = None) -> list[ModelStreamPart]:
    """Return a reply that asks for the echo tool and reports the given usage, or none."""
    return [
        ToolCall(call_id="c", name="echo", input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage),
    ]


def text_turn(text: str, input_tokens: int = 10, output_tokens: int = 5) -> list[ModelStreamPart]:
    """Return a reply that says `text` and reports the given usage."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens),
        ),
    ]


def usage_of(events: Sequence[AgentEvent]) -> list[Usage]:
    """Return the usage the events report."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


def utf8_length(value: JsonValue) -> int:
    """Return the UTF-8 byte length of the compact JSON text of `value`."""
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


class Failing:
    """A model whose stream fails at once, saying whether its request was sent, or not."""

    id = "test:failing"

    def __init__(self, request_sent: bool | None = None) -> None:
        """Keep what the error part says about the request."""
        self._request_sent = request_sent

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield one error part."""
        if self._request_sent is None:
            yield ErrorPart(error=RuntimeError("connection reset"))
        else:
            yield ErrorPart(
                error=RuntimeError("connection refused"), request_sent=self._request_sent
            )


@dataclass(frozen=True)
class Quota:
    """The caller's own value: an output-token quota."""

    quota: int


class LimitTheTokensOfARunTest(OfflineAsyncTestCase):
    """Limit the tokens of a run."""

    async def test_max_output_tokens(self) -> None:
        """given maxOutputTokens: 100, when model calls use 60 then 40 output tokens, then each
        request carries the output tokens left and the run ends with budget once none are left,
        without another model call; a single model call that reports more than maxOutputTokens ends
        the run with budget after it
        """
        model = ScriptedModel(
            [
                tool_turn(ReportedUsage(input_tokens=10, output_tokens=60)),
                tool_turn(ReportedUsage(input_tokens=10, output_tokens=40)),
                text_turn("never sent"),
            ]
        )
        budget = Budget(max_steps=5, max_output_tokens=100)
        agent = define_agent(name="writer", model=model, tools=[echo], budget=budget)

        result = await agent.run("Write a long story.").result

        self.assertEqual([request.max_output_tokens for request in model.requests], [100, 40])
        self.assertEqual(result.stop_reason, "budget")
        self.assertEqual(result.usage, Usage(input_tokens=20, output_tokens=100))

        # A model call may report more output tokens than were left: the run still counts them all,
        # and stops after that model call with budget, without a model call allowed below one token.
        over = ScriptedModel(
            [tool_turn(ReportedUsage(input_tokens=10, output_tokens=60)), text_turn("never")]
        )
        small = define_agent(
            name="writer",
            model=over,
            tools=[echo],
            budget=Budget(max_steps=5, max_output_tokens=20),
        )
        overrun = await small.run("Write a long story.").result
        self.assertEqual([request.max_output_tokens for request in over.requests], [20])
        self.assertEqual(overrun.stop_reason, "budget")
        self.assertEqual(overrun.usage, Usage(input_tokens=10, output_tokens=60))

    async def test_max_input_tokens_at_the_bound(self) -> None:
        """given maxInputTokens equal to the request’s byte length, then one below it, when the run
        starts, then the first calls the model and the second ends with budget without calling it
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        question = "Où est ma commande ? 🚚"
        # The request the agent will send: its input bound is request_byte_length of this request.
        planned = ModelRequest(
            messages=(UserMessage(content=(TextPart(text=question),)),),
            tools=(),
            tool_choice="auto",
            response_format=TextFormat(),
        )
        bound = request_byte_length(planned)

        fits = ScriptedModel([text_turn("Elle arrive jeudi.")])
        exact = define_agent(
            name="exact", model=fits, budget=Budget(max_steps=1, max_input_tokens=bound)
        )
        self.assertEqual((await exact.run(question).result).stop_reason, "end")
        self.assertEqual(len(fits.requests), 1)
        self.assertEqual(request_byte_length(fits.requests[0]), bound)

        short = ScriptedModel([text_turn("never sent")])
        below = define_agent(
            name="below", model=short, budget=Budget(max_steps=1, max_input_tokens=bound - 1)
        )
        self.assertEqual((await below.run(question).result).stop_reason, "budget")
        self.assertEqual(len(short.requests), 0)

    async def test_request_byte_length(self) -> None:
        """given a request, when requestByteLength measures it, then it is the UTF-8 byte length of
        its JSON text without the signal
        """
        # The signal is an argument of `stream`, never a field of the request.
        request = ModelRequest(
            messages=(
                SystemMessage(content="Réponds en français."),
                UserMessage(content=(TextPart(text="Bonjour 👋"),)),
                AssistantMessage(content=(TextPart(text="Bonjour !"),)),
            ),
            tools=(ToolSpec(name="echo", description="Écho.", input_schema={"type": "object"}),),
            tool_choice="auto",
            response_format=TextFormat(),
            max_output_tokens=64,
        )
        sent: dict[str, JsonValue] = {
            "messages": [
                {"role": "system", "content": "Réponds en français."},
                {"role": "user", "content": [{"type": "text", "text": "Bonjour 👋"}]},
                {"role": "assistant", "content": [{"type": "text", "text": "Bonjour !"}]},
            ],
            "tools": [{"name": "echo", "description": "Écho.", "inputSchema": {"type": "object"}}],
            "toolChoice": "auto",
            "responseFormat": {"type": "text"},
            "maxOutputTokens": 64,
        }

        self.assertEqual(request_byte_length(request), utf8_length(sent))
        self.assertEqual(
            request_byte_length(replace(request, messages=())),
            utf8_length({**sent, "messages": []}),
        )

    async def test_missing_usage_is_charged_at_its_worst_case(self) -> None:
        """given a model that reports no usage, or a count that is not a non-negative integer, when
        the model call ends, then the missing count is charged at its worst case and the usage is
        estimated, also in the run total
        """
        model = ScriptedModel(
            [
                tool_turn(),
                tool_turn(ReportedUsage(input_tokens=-5, output_tokens=3)),
                text_turn("Done.", 10, 5),
            ]
        )
        agent = define_agent(name="opaque", model=model, tools=[echo], budget=Budget(max_steps=3))

        run = agent.run("Go.")
        usage = usage_of(await events_of(run))
        result = await run.result

        first_input = model.requests[0]
        second_input = model.requests[1]
        self.assertEqual(
            usage,
            [
                # No usage: the input bound of the request, and the output tokens it allowed (none
                # without an output limit; with one, the tokens left, as its max_output_tokens).
                Usage(
                    input_tokens=request_byte_length(first_input), output_tokens=0, estimated=True
                ),
                # A negative input count is not trusted: its worst case replaces it.
                Usage(
                    input_tokens=request_byte_length(second_input), output_tokens=3, estimated=True
                ),
                Usage(input_tokens=10, output_tokens=5),
            ],
        )
        self.assertTrue(result.usage.estimated)
        self.assertEqual(result.usage.output_tokens, 8)

    async def test_failure_before_and_after_the_request_was_sent(self) -> None:
        """given a model call that fails before its request was sent, and one that fails after, when
        the run handles them, then the first is not charged and the second is charged at its worst
        case before run.error
        """
        unsent = define_agent(name="unsent", model=Failing(False), budget=Budget(max_steps=1)).run(
            "Hi"
        )
        unsent_events = await events_of(unsent)
        self.assertEqual(usage_of(unsent_events), [])
        self.assertEqual((await unsent.result).usage, Usage(input_tokens=0, output_tokens=0))
        last = unsent_events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.message, "connection refused")

        sent = define_agent(
            name="sent", model=Failing(), budget=Budget(max_steps=1, max_output_tokens=20)
        ).run("Hi")
        sent_events = await events_of(sent)
        self.assertEqual(
            [event_to_json(event)["type"] for event in sent_events[-2:]], ["usage", "run.error"]
        )
        charged = usage_of(sent_events)[0]
        self.assertEqual(charged.output_tokens, 20)
        self.assertTrue(charged.estimated)

    async def test_caller_quota_in_before_model(self) -> None:
        """given a caller quota in beforeModel that denies once 12 output tokens are used, when the
        run steps, then each hook sees the usage counted so far and the run ends with denied
        """
        model = ScriptedModel(
            [
                tool_turn(ReportedUsage(input_tokens=10, output_tokens=7)),
                tool_turn(ReportedUsage(input_tokens=20, output_tokens=7)),
                text_turn("never sent"),
            ]
        )
        seen: list[Usage] = []

        def quota(ctx: StepContext) -> Decision:
            assert isinstance(ctx.context, Quota)
            seen.append(ctx.usage)
            if ctx.usage.output_tokens >= ctx.context.quota:
                return Deny(reason="monthly quota reached")
            return Proceed()

        agent = define_agent(
            name="metered",
            model=model,
            tools=[echo],
            middleware=[Middleware(before_model=quota)],
            budget=Budget(max_steps=5),
        )

        run = agent.run("Go.", context=Quota(quota=12))
        events = await events_of(run)

        self.assertEqual(
            seen,
            [
                Usage(input_tokens=0, output_tokens=0),
                Usage(input_tokens=10, output_tokens=7),
                Usage(input_tokens=30, output_tokens=14),
            ],
        )
        self.assertEqual(len(model.requests), 2)
        self.assertEqual(
            events[-2:],
            [
                DecisionMade(hook="beforeModel", decision=Deny(reason="monthly quota reached")),
                RunFinished(stop_reason="denied"),
            ],
        )
        self.assertEqual((await run.result).usage, Usage(input_tokens=30, output_tokens=14))
