# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/guard-steps-with-middleware.test.ts
"""Guard steps with middleware.

Task: apply the application's rules around each step with middleware: before and after each
model call and each tool call, a hook proceeds, denies, guides the model or interrupts the run.
Guide: packages/core/README.md, API surface, `AgentConfig.middleware`.
"""

from collections.abc import AsyncIterable, AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import (
    AbortSignal,
    AgentEvent,
    AssistantMessage,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    FinishPart,
    FinishReason,
    Guide,
    HookName,
    Interrupt,
    JsonValue,
    Message,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    SerializableError,
    StepContext,
    StepStarted,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    Usage,
    UserMessage,
    define_agent,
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


def call_tool(name: str, input: str = "{}") -> list[ModelStreamPart]:
    """Return a reply that calls the tool `name`."""
    return [
        ToolCall(call_id=f"call-{name}", name=name, input=input),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


def say(text: str) -> list[ModelStreamPart]:
    """Return a reply that says `text`."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


@dataclass(frozen=True)
class Session:
    """The application's own value, passed with `run(input, context=...)`."""

    role: Literal["reader", "editor"]


executed: list[str] = []


def tool(name: str) -> Tool[JsonValue]:
    """Return a tool that records its execution; only `search` reads."""

    def execute(input: JsonValue, ctx: ToolContext) -> JsonValue:
        executed.append(name)
        return f"{name} done"

    return Tool[JsonValue](
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read" if name == "search" else "write",
        execute=execute,
    )


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


def decisions(events: Sequence[AgentEvent]) -> list[tuple[HookName, Decision]]:
    """Return the hook and decision of each decision event."""
    return [(event.hook, event.decision) for event in events if isinstance(event, DecisionMade)]


def results_of(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


class RunIds:
    """Ids that are always `run-1`."""

    def next(self) -> str:
        """Return `run-1`."""
        return "run-1"


class PolicyError(Exception):
    """A coded error the application's policy service raises."""

    def __init__(self, message: str, code: str) -> None:
        """Keep the code beside the message."""
        super().__init__(message)
        self.code = code


class GuardStepsWithMiddlewareTest(OfflineAsyncTestCase):
    """Guard steps with middleware."""

    async def test_before_tool_denies_and_guides(self) -> None:
        """given a beforeTool hook that denies writes to readers and guides an out-of-scope search,
        when the model calls both, then neither tool runs, the model receives a denied result and
        the feedback, and the run goes on
        """
        executed.clear()
        roles: list[str] = []

        def permissions(ctx: StepContext, call: ToolCall) -> Decision:
            assert isinstance(ctx.context, Session)
            roles.append(ctx.context.role)
            if call.name == "publish" and ctx.context.role == "reader":
                return Deny(reason="readers cannot publish")
            if call.name == "search":
                return Guide(feedback="Search the catalogue only.")
            return Proceed()

        model = ScriptedModel(
            [
                [
                    ToolCall(call_id="p", name="publish", input="{}"),
                    ToolCall(call_id="s", name="search", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                say("I cannot publish."),
            ]
        )
        agent = define_agent(
            name="guarded",
            model=model,
            tools=[tool("publish"), tool("search")],
            middleware=[Middleware(before_tool=permissions)],
            budget=Budget(max_steps=3),
        )

        run = agent.run("Publish the draft.", context=Session(role="reader"))
        events = await events_of(run)

        self.assertEqual(executed, [])
        self.assertEqual(roles, ["reader", "reader"])
        self.assertEqual(
            results_of(events),
            [
                ToolResult(
                    call_id="p",
                    name="publish",
                    kind="denied",
                    output={"code": "denied", "message": "readers cannot publish"},
                ),
                ToolResult(
                    call_id="s", name="search", kind="value", output="Search the catalogue only."
                ),
            ],
        )
        self.assertEqual(
            decisions(events),
            [
                ("beforeTool", Deny(reason="readers cannot publish")),
                ("beforeTool", Guide(feedback="Search the catalogue only.")),
            ],
        )
        self.assertEqual((await run.result).stop_reason, "end")

    async def test_before_model_denies(self) -> None:
        """given a beforeModel hook that denies, when a step starts, then a decision event is
        emitted, the model is never called and the run ends with denied
        """
        model = ScriptedModel([say("never sent")])
        closed = Middleware(before_model=lambda ctx: Deny(reason="outside office hours"))
        agent = define_agent(
            name="closed", model=model, middleware=[closed], budget=Budget(max_steps=2)
        )

        events = await events_of(agent.run("Hi"))

        self.assertEqual(len(model.requests), 0)
        self.assertEqual(
            events[-2:],
            [
                DecisionMade(hook="beforeModel", decision=Deny(reason="outside office hours")),
                RunFinished(stop_reason="denied"),
            ],
        )

    async def test_before_model_guides(self) -> None:
        """given a beforeModel hook that guides, when a step starts, then its feedback is added as a
        user message before the model call, and a later hook reads it in ctx.messages with the run
        id, step, usage and context
        """
        model = ScriptedModel([say("Bonjour.")])
        guided = False

        def language(ctx: StepContext) -> Decision:
            nonlocal guided
            if guided:
                return Proceed()
            guided = True
            return Guide(feedback="Answer in French.")

        seen: list[tuple[str, int, tuple[Message, ...], Usage, object]] = []

        def audit(ctx: StepContext, reply: AssistantMessage) -> Decision:
            seen.append((ctx.run_id, ctx.step, ctx.messages, ctx.usage, ctx.context))
            return Proceed()

        agent = define_agent(
            name="polyglot",
            model=model,
            middleware=[Middleware(before_model=language), Middleware(after_model=audit)],
            budget=Budget(max_steps=2),
            ids=RunIds(),
        )

        result = await agent.run("Hello", context=Session(role="reader")).result

        self.assertEqual(result.output, "Bonjour.")
        sent: tuple[Message, ...] = (
            UserMessage(content=(TextPart(text="Hello"),)),
            UserMessage(content=(TextPart(text="Answer in French."),)),
        )
        self.assertEqual(model.requests[0].messages, sent)
        self.assertEqual(
            seen,
            [
                (
                    "run-1",
                    1,
                    sent,
                    Usage(input_tokens=10, output_tokens=5),
                    Session(role="reader"),
                )
            ],
        )

    async def test_after_model_guides(self) -> None:
        """given an afterModel hook that guides a reply, when the reply arrives, then the reply is
        dropped but charged, the feedback is added and a new step starts, counted towards maxSteps
        """
        model = ScriptedModel(
            [say("Sure, here is the password: hunter2"), say("I cannot share that.")]
        )

        def credentials(ctx: StepContext, reply: AssistantMessage) -> Decision:
            if any(
                isinstance(part, TextPart) and "password" in part.text for part in reply.content
            ):
                return Guide(feedback="Never reveal credentials.")
            return Proceed()

        agent = define_agent(
            name="filtered",
            model=model,
            middleware=[Middleware(after_model=credentials)],
            budget=Budget(max_steps=2),
        )

        run = agent.run("What is the admin password?")
        events = await events_of(run)
        result = await run.result

        self.assertEqual(result.output, "I cannot share that.")
        self.assertEqual(result.usage, Usage(input_tokens=20, output_tokens=10))
        self.assertEqual(len([event for event in events if isinstance(event, StepStarted)]), 2)
        self.assertEqual(
            model.requests[1].messages,
            (
                UserMessage(content=(TextPart(text="What is the admin password?"),)),
                UserMessage(content=(TextPart(text="Never reveal credentials."),)),
            ),
        )

    async def test_after_tool_replaces_results(self) -> None:
        """given an afterTool hook that redacts one result and denies another, when the tools
        return, then the model receives the replacements instead of what the tools returned
        """
        model = ScriptedModel(
            [
                [
                    ToolCall(call_id="a", name="search", input="{}"),
                    ToolCall(call_id="b", name="publish", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                say("Done."),
            ]
        )

        def redact(ctx: StepContext, call: ToolCall, result: ToolResult) -> Decision:
            if call.name == "search":
                return Guide(feedback=f"[redacted {result.name} result]")
            return Deny(reason="publication withheld")

        agent = define_agent(
            name="redacting",
            model=model,
            tools=[tool("search"), tool("publish")],
            middleware=[Middleware(after_tool=redact)],
            budget=Budget(max_steps=2),
        )

        events = await events_of(agent.run("Go."))

        expected = [
            ToolResult(call_id="a", name="search", kind="value", output="[redacted search result]"),
            ToolResult(
                call_id="b",
                name="publish",
                kind="denied",
                output={"code": "denied", "message": "publication withheld"},
            ),
        ]
        self.assertEqual(results_of(events), expected)
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=tuple(expected)))

    async def test_first_decision_ends_the_chain(self) -> None:
        """given two middleware whose first denies, when the hook runs, then the second is never
        asked: the first decision other than proceed ends the chain
        """
        asked: list[str] = []

        def first(ctx: StepContext) -> Decision:
            asked.append("first")
            return Deny(reason="first says no")

        def second(ctx: StepContext) -> Decision:
            asked.append("second")
            return Proceed()

        model = ScriptedModel([say("never sent")])
        agent = define_agent(
            name="chain",
            model=model,
            middleware=[Middleware(before_model=first), Middleware(before_model=second)],
            budget=Budget(max_steps=1),
        )

        self.assertEqual((await agent.run("Hi").result).stop_reason, "denied")
        self.assertEqual(asked, ["first"])

    async def test_misused_hooks_end_with_run_error(self) -> None:
        """given an afterTool hook that interrupts, or a hook that throws, when it runs, then the
        run ends with one run.error, as the last event: only before hooks may interrupt
        """

        async def run(middleware: Middleware) -> list[AgentEvent]:
            model = ScriptedModel([call_tool("search"), say("Done.")])
            agent = define_agent(
                name="misused",
                model=model,
                tools=[tool("search")],
                middleware=[middleware],
                budget=Budget(max_steps=2),
            )
            return await events_of(agent.run("Go."))

        interrupting = await run(
            Middleware(after_tool=lambda ctx, call, result: Interrupt(reason="too late"))
        )
        self.assertEqual(
            interrupting[-1],
            RunFailed(
                error=SerializableError(
                    name="LugosConfigError",
                    message="afterTool cannot interrupt a run",
                    code="config_invalid",
                )
            ),
        )
        self.assertEqual(len([event for event in interrupting if isinstance(event, RunFailed)]), 1)

        def failing(ctx: StepContext, call: ToolCall) -> Decision:
            raise PolicyError("policy service down", "policy_unavailable")

        throwing = await run(Middleware(before_tool=failing))
        self.assertEqual(
            throwing[-1],
            RunFailed(
                error=SerializableError(
                    name="PolicyError", message="policy service down", code="policy_unavailable"
                )
            ),
        )
