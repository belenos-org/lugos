# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/attach-caller-identity.test.ts
"""Task: attach your agent id and a pseudonymous user id to your traces.

This page shows which spans carry them, that lugos's own attributes win, and that without the
options no identity is recorded.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.otel import RunAttributes, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer


@dataclass(frozen=True, kw_only=True)
class Session:
    """The run's context: a hashed user id, never a name or an email address."""

    user_hash: str


async def traced_run(
    agent_id: str | None = None,
    run_attributes: Callable[[Mapping[str, object]], RunAttributes] | None = None,
) -> tuple[RecordingTracer, list[str]]:
    """Run one traced support run; return its tracer and the users its tool saw."""
    seen: list[str] = []

    def lookup(_input: object, ctx: ToolContext) -> object:
        # The run's context reaches the tools through the traced agent, as through any agent.
        assert isinstance(ctx.context, Session)
        seen.append(ctx.context.user_hash)
        return {"status": "shipped"}

    tracer = RecordingTracer()
    agent = define_agent(
        name="support",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="lookup_order", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="It has shipped."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[
            Tool(
                name="lookup_order",
                description="Look up the user's order.",
                input_schema={"type": "object"},
                effect="read",
                execute=lookup,
            )
        ],
        budget=Budget(max_steps=4),
    )
    traced = traced_agent(agent, tracer=tracer, agent_id=agent_id, run_attributes=run_attributes)
    await traced.run("Where is my order?", context=Session(user_hash="u-9f3a")).result
    return tracer, seen


class AttachCallerIdentityTest(OfflineAsyncTestCase):
    """Attach caller identity."""

    async def test_identity(self) -> None:
        """FR-OT7: given tracedAgent with agentId 'agent-7' and runAttributes giving user.hash
        and gen_ai.agent.name, when a run is traced, then every span has gen_ai.agent.id
        'agent-7', the agent span has user.hash 'h1' and keeps lugos's gen_ai.agent.name; a run
        started without options gets them too; without the options no such attribute exists
        """
        calls: list[Mapping[str, object]] = []

        def identity(options: Mapping[str, object]) -> RunAttributes:
            # Called once per run with the run's keyword arguments: here a hashed user id from
            # its context. lugos's own attributes overwrite any it repeats.
            calls.append(options)
            context = options.get("context")
            hashed = context.user_hash if isinstance(context, Session) else None
            return {"user.hash": "h1" if hashed == "u-9f3a" else "other", "gen_ai.agent.name": "x"}

        tracer, seen = await traced_run("agent-7", identity)
        self.assertEqual(calls, [{"context": Session(user_hash="u-9f3a")}])
        self.assertEqual(seen, ["u-9f3a"])
        self.assertEqual(
            sorted(span.name for span in tracer.spans),
            ["chat model", "chat model", "execute_tool lookup_order", "invoke_agent support"],
        )
        for span in tracer.spans:
            self.assertEqual(span.attributes["gen_ai.agent.id"], "agent-7")
        run = tracer.one("invoke_agent support")
        self.assertEqual(run.attributes["user.hash"], "h1")
        self.assertEqual(run.attributes["gen_ai.agent.name"], "support")
        for span in tracer.spans:
            if span is not run:
                self.assertNotIn("user.hash", span.attributes)  # the agent span only
                self.assertEqual(span.attributes["gen_ai.agent.name"], "support")

        # Without the options, lugos records no identity of its own.
        anonymous, _ = await traced_run()
        self.assertEqual(len(anonymous.spans), 4)
        for span in anonymous.spans:
            self.assertNotIn("gen_ai.agent.id", span.attributes)
            self.assertNotIn("user.hash", span.attributes)

        # A run started without options, such as a nightly job, still gets the caller's
        # attributes: run_attributes is called with no keyword argument.
        nightly_tracer = RecordingTracer()
        nightly = define_agent(
            name="nightly",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Nothing to report."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ]
                ]
            ),
            budget=Budget(max_steps=1),
        )
        given: list[Mapping[str, object]] = []

        def hashed(options: Mapping[str, object]) -> RunAttributes:
            given.append(options)
            context = options.get("context")
            return {"user.hash": context.user_hash if isinstance(context, Session) else "anonymous"}

        await (
            traced_agent(nightly, tracer=nightly_tracer, run_attributes=hashed)
            .run("Summarise the day.")
            .result
        )
        self.assertEqual(given, [{}])
        job = nightly_tracer.one("invoke_agent nightly")
        self.assertEqual(job.attributes["user.hash"], "anonymous")
