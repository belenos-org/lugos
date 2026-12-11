# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`scored_agent` takes any agent that runs like one: a scored agent, or a hand-written wrapper
(review 2026-12-11, quality-py-01). pyright strict checks the calls below.
"""

from lugos.core import (
    AbortSignal,
    Agent,
    Approvals,
    Budget,
    Conversation,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelStreamPart,
    RunHandle,
    RunInput,
    SavePort,
    SerializedRunState,
    TextDeltaPart,
    define_agent,
)
from lugos.evals import Feedback, ScoredAgent, scored_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Within 14 days."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


class Counted:
    """A hand-written wrapper, not an `Agent`: it counts the runs of the agent it wraps."""

    def __init__(self, agent: Agent) -> None:
        """Wrap `agent`."""
        self.runs = 0
        self._agent = agent

    @property
    def name(self) -> str:
        """The wrapped agent's name."""
        return self._agent.name

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Count the run, then start it on the wrapped agent."""
        self.runs += 1
        return self._agent.run(
            input,
            context=context,
            signal=signal,
            model=model,
            resume=resume,
            approvals=approvals,
            conversation=conversation,
            durable=durable,
        )


def help_desk() -> Agent:
    """Return an agent that answers once."""
    return define_agent(name="help-desk", model=fake_model([ANSWER]), budget=Budget(max_steps=2))


def scored(agent: Counted | ScoredAgent, records: list[Feedback]) -> ScoredAgent:
    """Score every run of `agent` with no scorer; keep the records."""
    return scored_agent(
        agent, scorers=[], sample=lambda _run: True, sink=records.extend, clock=fixed_clock(0)
    )


class WrappedAgentsTest(OfflineAsyncTestCase):
    """scored_agent takes any agent that runs like one."""

    async def test_wrapped(self) -> None:
        """given a hand-written wrapper and a scored agent, when each is scored and run, then the
        run ends with the inner agent's output and the wrapper saw it
        """
        records: list[Feedback] = []
        counted = Counted(help_desk())
        twice = scored(scored(counted, records), records)

        result = await twice.run("When are refunds paid?").result
        await twice.flush()

        self.assertEqual((result.stop_reason, result.output), ("end", "Within 14 days."))
        self.assertEqual(counted.runs, 1)
