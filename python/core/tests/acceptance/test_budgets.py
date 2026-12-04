# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/budgets.test.ts
"""Budgets."""

import json
import math
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunResult,
    RunStarted,
    SerializableError,
    StepContext,
    StopReason,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
    event_to_json,
    request_byte_length,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, collect, text_turn
from ..support.seeded import Seeded

LOOK = Tool[object](
    name="look",
    description="Looks.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: "seen",
)


def look_turn(call_id: str, usage: ReportedUsage | None = None) -> list[ModelStreamPart]:
    """Return a reply that calls `look`, with the given usage or none."""
    return [
        ToolCall(call_id=call_id, name="look", input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage),
    ]


def malformed(**counts: float) -> ReportedUsage:
    """Return usage whose counts a provider got wrong: not integers, or negative."""
    return replace(ReportedUsage(), **counts)


def input_bound(request: ModelRequest) -> int:
    """Return the input bound of a request: its byte length without the output bound."""
    return request_byte_length(replace(request, max_output_tokens=None))


def usages(events: list[AgentEvent]) -> list[Usage]:
    """Return the usage the events report."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


def kinds(events: list[AgentEvent]) -> list[JsonValue]:
    """Return the type of each event."""
    return [event_to_json(event)["type"] for event in events]


def estimated(input_tokens: int, output_tokens: int) -> Usage:
    """Return an estimated usage."""
    return Usage(input_tokens=input_tokens, output_tokens=output_tokens, estimated=True)


def looking(model: ModelPort, budget: Budget, middleware: Sequence[Middleware] = ()) -> Agent:
    """Return an agent with the `look` tool."""
    return define_agent(
        name="a",
        model=model,
        tools=[LOOK],
        middleware=middleware,
        budget=budget,
        clock=FixedClock(),
        ids=SequentialIds(),
    )


class FailingModel:
    """Streams a delta, then raises."""

    id = "test:failing"

    def __init__(self) -> None:
        """Record every request."""
        self.requests: list[ModelRequest] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield `Hel`, then fail."""
        self.requests.append(request)
        yield TextDeltaPart(delta="Hel")
        raise ConnectionResetError("connection reset")


class UnsentError(Exception):
    """A failure before the request left."""

    request_sent = False


class BudgetsTest(OfflineAsyncTestCase):
    """Budgets."""

    async def test_output_bound(self) -> None:
        """FR-B1: given maxOutputTokens: 100 with 60 already used, when the next request is built,
        then its maxOutputTokens is 40, and with 100 used the run ends with budget and the model is
        not called
        """
        used60 = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=60)),
                text_turn(["ok"], 10, 5),
            ]
        )
        budget = Budget(max_steps=5, max_output_tokens=100)

        first = await looking(used60, budget).run("Go").result
        self.assertEqual([request.max_output_tokens for request in used60.requests], [100, 40])
        self.assertEqual(first.stop_reason, "end")

        used100 = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=100)),
                text_turn(["never"]),
            ]
        )
        second = await looking(used100, budget).run("Go").result
        self.assertEqual(len(used100.requests), 1)
        self.assertEqual(second.stop_reason, "budget")

    async def test_input_bound(self) -> None:
        """FR-B2: given maxInputTokens equal to requestByteLength(request), then 1 below it, when
        the step starts, then equal calls the model, and one below ends the run with budget
        without calling the model
        """
        bound = request_byte_length(
            ModelRequest(messages=(UserMessage(content=(TextPart(text="Go"),)),))
        )

        async def run(max_input_tokens: int) -> tuple[ScriptedModel, list[AgentEvent]]:
            model = ScriptedModel([text_turn(["ok"], 10, 1)])
            budget = Budget(max_steps=1, max_input_tokens=max_input_tokens)
            agent = define_agent(
                name="a", model=model, budget=budget, clock=FixedClock(), ids=SequentialIds()
            )
            return model, await collect(agent.run("Go"))

        model, events = await run(bound)
        self.assertEqual([request_byte_length(request) for request in model.requests], [bound])
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="ok"))

        model, events = await run(bound - 1)
        self.assertEqual(len(model.requests), 0)
        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="a", model="test:scripted"),
                RunFinished(stop_reason="budget"),
            ],
        )

    async def test_quota_policy(self) -> None:
        """FR-B3: given a caller quota policy in beforeModel that denies once the usage in its hook
        context reaches a threshold, when the run steps, then each hook context carries the usage
        of the usage events before it, the model call past the threshold is not made, and the run
        ends with denied
        """
        model = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=30)),
                look_turn("c2"),
                text_turn(["never"]),
            ]
        )
        seen: list[Usage] = []

        # The caller's policy: here a token quota; a money cap multiplies the counts by its prices.
        def quota(ctx: StepContext) -> Decision:
            seen.append(ctx.usage)
            return Deny(reason="quota reached") if ctx.usage.output_tokens >= 50 else Proceed()

        agent = looking(
            model, Budget(max_steps=5, max_output_tokens=100), [Middleware(before_model=quota)]
        )
        run = agent.run("Go")
        events = await collect(run)

        unreported = input_bound(model.requests[1])
        self.assertEqual(
            usages(events),
            [Usage(input_tokens=10, output_tokens=30), estimated(unreported, 70)],
        )
        self.assertEqual(
            seen,
            [
                Usage(input_tokens=0, output_tokens=0),
                Usage(input_tokens=10, output_tokens=30),
                estimated(10 + unreported, 100),
            ],
        )
        self.assertEqual(len(model.requests), 2)
        self.assertEqual(
            events[-2:],
            [
                DecisionMade(hook="beforeModel", decision=Deny(reason="quota reached")),
                RunFinished(stop_reason="denied"),
            ],
        )
        self.assertEqual((await run.result).usage, seen[-1])

    async def test_usage_events(self) -> None:
        """FR-B4: given any model, when each model call ends, then a usage event carries its
        tokens and RunResult.usage is their sum
        """
        model = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=5)),
                text_turn(["ok"], 20, 7),
            ]
        )
        run = looking(model, Budget(max_steps=2)).run("Go")
        events = await collect(run)

        self.assertEqual(
            [event for event in events if isinstance(event, UsageReported)],
            [
                UsageReported(usage=Usage(input_tokens=10, output_tokens=5)),
                UsageReported(usage=Usage(input_tokens=20, output_tokens=7)),
            ],
        )
        self.assertEqual(
            await run.result,
            RunResult(
                output="ok", usage=Usage(input_tokens=30, output_tokens=12), stop_reason="end"
            ),
        )

    async def test_failed_model_call_is_charged(self) -> None:
        """FR-B4: given any model, when a model call fails after it was sent, then a usage event
        with its worst case precedes run.error
        """
        failing = FailingModel()
        error_part = ScriptedModel([[ErrorPart(error=RuntimeError("cut"))]])
        for model, requests in ((failing, failing.requests), (error_part, error_part.requests)):
            events = await collect(
                define_agent(
                    name="a",
                    model=model,
                    budget=Budget(max_steps=1, max_output_tokens=50),
                    clock=FixedClock(),
                    ids=SequentialIds(),
                ).run("Go")
            )
            self.assertEqual(kinds(events[-2:]), ["usage", "run.error"])
            self.assertEqual(usages(events), [estimated(input_bound(requests[0]), 50)])

        # A failure before any model call charges nothing.
        def hook_failed(_ctx: StepContext) -> Decision:
            raise RuntimeError("hook failed")

        unused = ScriptedModel([text_turn(["never"])])
        refused = await collect(
            define_agent(
                name="a",
                model=unused,
                middleware=[Middleware(before_model=hook_failed)],
                budget=Budget(max_steps=1),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")
        )
        self.assertEqual(len(unused.requests), 0)
        self.assertEqual(usages(refused), [])
        self.assertIsInstance(refused[-1], RunFailed)

    async def test_request_not_sent(self) -> None:
        """FR-B7: given a model port whose error part carries requestSent: false, and one without
        the flag, when the model call fails, then the first charges nothing and emits no usage
        event; the second is charged at its worst case before run.error
        """
        not_sent = ScriptedModel(
            [[ErrorPart(error=RuntimeError("no credential"), request_sent=False)]]
        )

        class Rejected:
            id = "test:rejected"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                raise UnsentError("no credential")
                yield TextDeltaPart(delta="never")

        class Throwing:
            id = "test:throwing"

            def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                raise UnsentError("no credential")

        sent = ScriptedModel([[ErrorPart(error=RuntimeError("cut"))]])

        async def run_with(model: ModelPort) -> tuple[list[AgentEvent], RunResult]:
            run = define_agent(
                name="a",
                model=model,
                budget=Budget(max_steps=1, max_output_tokens=50),
                clock=FixedClock(),
                ids=SequentialIds(),
            ).run("Go")
            return await collect(run), await run.result

        for model in (not_sent, Rejected(), Throwing()):
            events, result = await run_with(model)
            self.assertEqual(kinds(events), ["run.started", "step.started", "run.error"])
            self.assertEqual(result.usage, Usage(input_tokens=0, output_tokens=0))

        events, _ = await run_with(sent)
        self.assertEqual(
            events[-2:],
            [
                UsageReported(usage=estimated(input_bound(sent.requests[0]), 50)),
                RunFailed(error=SerializableError(name="RuntimeError", message="cut")),
            ],
        )

    async def test_generated_budgets(self) -> None:
        """FR-B5: given 200 scripts and budgets generated from a fixed seed, some of whose replies
        ignore the output bound, each with its expected stop computed independently of the core,
        when they run, then every run stops with its expected reason, no model call starts without
        fitting the remaining token limits, and the totals exceed a limit only by what a reply
        reported beyond its bound
        """
        random = Seeded(20261129)
        stops: set[StopReason] = set()
        overruns = 0
        for index in range(200):
            scenario = generate(random)
            expected = oracle(scenario)
            model = GeneratedModel(scenario.turns)
            agent = looking(model, scenario.budget)

            result = await agent.run("Go").result

            label = f"case {index}: {scenario}"
            self.assertEqual(result.stop_reason, expected.stop, label)
            self.assertEqual(
                [request.max_output_tokens for request in model.requests], expected.sent, label
            )
            budget = scenario.budget
            if budget.max_input_tokens is not None:
                self.assertLessEqual(result.usage.input_tokens, budget.max_input_tokens, label)
            if budget.max_output_tokens is not None:
                self.assertLessEqual(
                    result.usage.output_tokens, budget.max_output_tokens + expected.excess, label
                )
                if result.usage.output_tokens > budget.max_output_tokens:
                    overruns += 1
            stops.add(expected.stop)
        self.assertEqual(sorted(stops), ["budget", "end", "max_steps"])
        self.assertGreater(overruns, 0)

    async def test_unreported_usage(self) -> None:
        """FR-B6: given a model that reports no usage, or counts that are not non-negative
        integers, when the model call ends, then each missing or invalid count is charged at its
        worst case, the usage event has estimated: true, and the token limits hold
        """
        unreported = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=5)),
                look_turn("c2"),
                look_turn("c3"),
            ]
        )
        invalid = ScriptedModel(
            [
                look_turn("c1", ReportedUsage(input_tokens=10, output_tokens=5)),
                look_turn("c2", malformed(input_tokens=math.nan, output_tokens=7)),
                look_turn("c3", malformed(input_tokens=-4, output_tokens=2.5)),
            ]
        )

        async def run_with(model: ScriptedModel) -> tuple[list[Usage], RunResult]:
            run = looking(model, Budget(max_steps=10, max_output_tokens=100)).run("Go")
            return usages(await collect(run)), await run.result

        def bound(model: ScriptedModel, call: int) -> tuple[int, int | None]:
            request = model.requests[call]
            return input_bound(request), request.max_output_tokens

        missing, result = await run_with(unreported)
        input_tokens, output_tokens = bound(unreported, 1)
        assert output_tokens is not None
        self.assertEqual(
            missing,
            [Usage(input_tokens=10, output_tokens=5), estimated(input_tokens, output_tokens)],
        )
        self.assertEqual(output_tokens, 95)
        self.assertEqual(result.stop_reason, "budget")
        self.assertEqual((result.usage.output_tokens, result.usage.estimated), (100, True))

        wrong, result = await run_with(invalid)
        self.assertEqual(
            wrong,
            [
                Usage(input_tokens=10, output_tokens=5),
                estimated(bound(invalid, 1)[0], 7),
                estimated(bound(invalid, 2)[0], 88),
            ],
        )
        self.assertEqual(result.stop_reason, "budget")
        self.assertEqual((result.usage.output_tokens, result.usage.estimated), (100, True))


@dataclass(frozen=True)
class GeneratedTurn:
    """A scripted reply; with `ignores_bound`, it reports its output even beyond the bound."""

    tool: bool
    usage: tuple[int, int] | None = None
    ignores_bound: bool = False


@dataclass(frozen=True)
class Scenario:
    """A generated budget and its replies."""

    budget: Budget
    turns: tuple[GeneratedTurn, ...]


@dataclass(frozen=True)
class Expected:
    """The stop, the output bounds sent and the tokens reported beyond them."""

    stop: StopReason
    sent: list[int | None]
    excess: int


def generate(random: Seeded) -> Scenario:
    """Draw a scenario, in the reference's order of draws."""
    max_steps = random.int(1, 6)
    max_input_tokens = random.int(100, 1500) if random.chance(0.4) else None
    max_output_tokens = random.int(0, 120) if random.chance(0.6) else None
    turns: list[GeneratedTurn] = []
    for _ in range(max_steps):
        tool = random.chance(0.75)
        if not random.chance(0.7):
            turns.append(GeneratedTurn(tool=tool))
            continue
        usage = (random.int(1, 60), random.int(1, 60))
        turns.append(GeneratedTurn(tool=tool, usage=usage, ignores_bound=random.chance(0.2)))
    budget = Budget(
        max_steps=max_steps, max_input_tokens=max_input_tokens, max_output_tokens=max_output_tokens
    )
    return Scenario(budget=budget, turns=tuple(turns))


class GeneratedModel:
    """Follows its script and honours the request's output bound, unless told not to."""

    id = "test:generated"

    def __init__(self, turns: Sequence[GeneratedTurn]) -> None:
        """Keep the turns and record every request."""
        self.turns = turns
        self.requests: list[ModelRequest] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn."""
        turn = self.turns[len(self.requests)]
        self.requests.append(request)
        if turn.tool:
            yield ToolCall(call_id=f"c{len(self.requests)}", name="look", input="{}")
        else:
            yield TextDeltaPart(delta="done")
        reason = FinishReason(unified="tool-calls" if turn.tool else "stop")
        if turn.usage is None:
            yield FinishPart(finish_reason=reason)
            return
        bound = request.max_output_tokens
        output = turn.usage[1] if turn.ignores_bound or bound is None else min(turn.usage[1], bound)
        usage = ReportedUsage(input_tokens=turn.usage[0], output_tokens=output)
        yield FinishPart(finish_reason=reason, usage=usage)


def oracle(scenario: Scenario) -> Expected:
    """Compute the expected stop and output bounds of a scenario without the core.

    It follows ADR 0002, section 3: byte lengths of the JSON request, from `json.dumps`. `excess`
    sums the output tokens that replies reported beyond their request's bound.
    """
    budget = scenario.budget
    messages: list[JsonValue] = [{"role": "user", "content": [{"type": "text", "text": "Go"}]}]
    spec: JsonValue = {"name": "look", "description": "Looks.", "inputSchema": {"type": "object"}}
    sent: list[int | None] = []
    used_in = used_out = excess = 0
    for step in range(budget.max_steps):
        request: JsonValue = {
            "messages": messages,
            "tools": [spec],
            "toolChoice": "auto",
            "responseFormat": {"type": "text"},
        }
        bound = len(json.dumps(request, separators=(",", ":"), ensure_ascii=False).encode())
        if budget.max_input_tokens is not None and used_in + bound > budget.max_input_tokens:
            return Expected(stop="budget", sent=sent, excess=excess)
        allowed = (
            math.inf if budget.max_output_tokens is None else budget.max_output_tokens - used_out
        )
        if allowed < 1:
            return Expected(stop="budget", sent=sent, excess=excess)
        sent.append(None if allowed == math.inf else int(allowed))
        turn = scenario.turns[step]
        if turn.usage is None:
            got_in, got_out = bound, 0 if allowed == math.inf else int(allowed)
        else:
            reported = turn.usage[1] if turn.ignores_bound else min(turn.usage[1], allowed)
            got_in, got_out = turn.usage[0], int(reported)
        used_in += got_in
        used_out += got_out
        if allowed != math.inf:
            excess += max(0, got_out - int(allowed))
        if not turn.tool:
            return Expected(stop="end", sent=sent, excess=excess)
        call_id = f"c{step + 1}"
        messages.append(
            {
                "role": "assistant",
                "content": [
                    {"type": "tool-call", "callId": call_id, "name": "look", "input": "{}"}
                ],
            }
        )
        messages.append(
            {
                "role": "tool",
                "content": [
                    {
                        "type": "tool-result",
                        "callId": call_id,
                        "name": "look",
                        "kind": "value",
                        "output": "seen",
                    }
                ],
            }
        )
    return Expected(stop="max_steps", sent=sent, excess=excess)
