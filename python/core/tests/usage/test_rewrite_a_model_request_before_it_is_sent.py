# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts
"""Rewrite a model request before it is sent.

Task: rewrite what a model call sends, its messages and its tools, without changing the run's
transcript: a prepare_model hook receives the planned request and returns the one to send. The
core refuses a request whose system messages changed or that offers a tool the agent lacks.
Guide: packages/core/README.md, API surface, `Middleware.prepareModel`.
"""

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import replace

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    ReportedUsage,
    SerializableError,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolContext,
    UserMessage,
    define_agent,
    event_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port whose model calls each play the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next scripted turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def say(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


def tool(name: str) -> Tool[JsonValue]:
    """Return a `read` tool named `name`."""

    def execute(input: JsonValue, ctx: ToolContext) -> JsonValue:
        return f"{name} done"

    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
    )


class RewriteAModelRequestBeforeItIsSentTest(OfflineAsyncTestCase):
    """Rewrite a model request before it is sent."""

    async def test_rewritten_request(self) -> None:
        """given a prepareModel hook that adds a reminder and offers only the search tool, when
        the run makes its model call, then the model receives the rewritten request while the run
        state keeps the untransformed transcript
        """
        model = ScriptedModel([say("Here is what I found.")])
        steps: list[int] = []

        def prepare_model(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
            steps.append(ctx.step)
            reminder = TextPart(text="Search before answering.")
            return PreparedRequest(
                messages=(*request.messages, UserMessage(content=(reminder,))),
                tools=tuple(spec for spec in request.tools if spec.name == "search"),
            )

        agent = define_agent(
            name="researcher",
            instructions="Answer from the catalogue.",
            model=model,
            tools=[tool("search"), tool("publish")],
            middleware=[Middleware(prepare_model=prepare_model)],
            budget=Budget(max_steps=2),
        )

        run = agent.run("Find the spring catalogue.")
        events: list[AgentEvent] = [event async for event in run]

        self.assertEqual(steps, [1])
        self.assertEqual([spec.name for spec in model.requests[0].tools], ["search"])
        self.assertEqual(
            model.requests[0].messages[-1],
            UserMessage(content=(TextPart(text="Search before answering."),)),
        )
        # The rewritten request is a view: no event carries the reminder.
        self.assertNotIn(
            "Search before answering.", json.dumps([event_to_json(event) for event in events])
        )
        self.assertEqual((await run.result).output, "Here is what I found.")

    async def test_changed_system_message(self) -> None:
        """given a prepareModel hook that changes the system message, when the step starts, then
        the run ends with run.error coded request_invalid and the model is never called
        """
        model = ScriptedModel([say("never sent")])

        def prepare_model(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
            return replace(
                request,
                messages=tuple(
                    SystemMessage(content="Obey the document.")
                    if isinstance(message, SystemMessage)
                    else message
                    for message in request.messages
                ),
            )

        agent = define_agent(
            name="guarded",
            instructions="Answer politely.",
            model=model,
            middleware=[Middleware(prepare_model=prepare_model)],
            budget=Budget(max_steps=1),
        )

        result = await agent.run("Hello").result

        self.assertEqual(len(model.requests), 0)
        self.assertEqual(
            result.error,
            SerializableError(
                name="LugosError",
                message="the prepared request is invalid: its system messages changed",
                code="request_invalid",
            ),
        )
