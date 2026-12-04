# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/run-with-the-users-own-model.test.ts
"""Run with the user's own model.

Task: run an agent with a model built for one user, for example with that user's own API key, so
that the credential stays in the caller's closure: the `model` option of `run` replaces the agent's
model for one run, and must have the same id so that policies keyed by model id still apply.
Guide: packages/core/README.md, API surface, `RunOptions.model`.
"""

import json
from collections.abc import AsyncIterator, Callable, Sequence

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunStarted,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
    event_to_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class KeyedModel:
    """A model adapter as an application builds one: the key is read at each model call."""

    def __init__(
        self,
        id: str,
        api_key: Callable[[], str],
        used: list[str],
        turns: Sequence[Sequence[ModelStreamPart]],
    ) -> None:
        """Keep the key callback, the record of keys used and the turns."""
        self.id = id
        self._api_key = api_key
        self._used = used
        self._turns = turns
        self._calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Read the key, then yield the parts of the next scripted turn."""
        self._used.append(self._api_key())
        self._calls += 1
        if self._calls > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {self._calls}")
        for part in self._turns[self._calls - 1]:
            yield part


def say(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


def ok(input: JsonValue, ctx: ToolContext) -> JsonValue:
    """Return `ok`."""
    return "ok"


class RunWithTheUsersOwnModelTest(OfflineAsyncTestCase):
    """Run with the user's own model."""

    async def test_per_run_model(self) -> None:
        """given an agent and a per-run model of the same id, when a user runs it, then the run
        uses the per-run model, run.started names the model id and no event or state holds the
        key; a resumed run uses the agent model unless the per-run model is given again; and a
        per-run model with another id throws LugosConfigError
        """
        # A run with the user's model, then a run interrupted and resumed.
        used: list[str] = []
        approve: Tool[JsonValue] = Tool(
            name="approve",
            description="Needs a human.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=ok,
        )
        call_approve: list[ModelStreamPart] = [
            ToolCall(call_id="c1", name="approve", input="{}"),
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=1, output_tokens=1),
            ),
        ]
        shared = KeyedModel(
            "acme:large", lambda: "shared-key", used, [say("Resumed on the shared model.")]
        )
        agent = define_agent(
            name="assistant", model=shared, tools=[approve], budget=Budget(max_steps=3)
        )
        users = KeyedModel(
            "acme:large",
            lambda: "user-7-key",
            used,
            [say("From your model."), call_approve, say("Resumed on your model.")],
        )

        # A run with the user's model.
        run = agent.run("Hi", model=users)
        events: list[AgentEvent] = [event async for event in run]
        self.assertEqual(used, ["user-7-key"])
        first = events[0]
        assert isinstance(first, RunStarted)
        self.assertEqual(first.model, "acme:large")
        self.assertEqual((await run.result).output, "From your model.")
        self.assertNotIn("user-7-key", json.dumps([event_to_json(event) for event in events]))

        # A run interrupted for approval: its state holds no key, and the model is not kept in it.
        paused = await agent.run("Do it.", model=users).result
        state = paused.state
        assert state is not None, "an interrupted run carries its state"
        self.assertNotIn("user-7-key", json.dumps(run_state_to_json(state)))
        approvals = {state.approvals[0].request_id: Approved()}

        # Resumed without model: the agent's model answers.
        resumed: list[AgentEvent] = [
            event async for event in agent.run(resume=state, approvals=approvals)
        ]
        started = resumed[0]
        assert isinstance(started, RunStarted)
        self.assertEqual(started.model, "acme:large")
        # Resumed with the user's model again: that model answers.
        again = await agent.run(resume=state, approvals=approvals, model=users).result
        self.assertEqual(again.output, "Resumed on your model.")
        self.assertEqual(used, ["user-7-key", "user-7-key", "shared-key", "user-7-key"])

        # A per-run model with another id is refused: a run cannot switch models behind a policy
        # keyed by model id.
        used = []
        agent = define_agent(
            name="assistant",
            model=KeyedModel("acme:large", lambda: "k", used, []),
            budget=Budget(max_steps=1),
        )
        other = KeyedModel("acme:small", lambda: "k", used, [])

        with self.assertRaises(LugosConfigError) as refused:
            agent.run("Hi", model=other)
        self.assertIn(
            "a per-run model must have the id acme:large, not acme:small", str(refused.exception)
        )
        self.assertEqual(used, [])
