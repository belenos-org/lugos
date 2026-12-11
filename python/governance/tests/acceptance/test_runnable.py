# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""An audited agent is a `RunnableAgent`, so it goes wherever an agent goes (review 2026-12-11,
quality-py-01). pyright strict checks the assignment below.
"""

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ModelStreamPart,
    RunnableAgent,
    TextDeltaPart,
    define_agent,
)
from lugos.governance import AuditEntry, AuditOptions, audited_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Hi."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


async def ask(agent: RunnableAgent) -> object:
    """Return the output of one run of `agent`, whatever agent it is."""
    return (await agent.run("Hello").result).output


class RunnableTest(OfflineAsyncTestCase):
    """An audited agent is a RunnableAgent."""

    async def test_audited(self) -> None:
        """given an audited agent typed as RunnableAgent, when a consumer runs it, then it gives
        the agent's output and the run is audited
        """
        entries: list[AuditEntry] = []
        greeter = define_agent(
            name="greeter", model=fake_model([ANSWER]), budget=Budget(max_steps=2)
        )
        agent: RunnableAgent = audited_agent(
            greeter, AuditOptions(sink=entries.append, clock=fixed_clock(0))
        )

        self.assertEqual(await ask(agent), "Hi.")
        self.assertEqual([entry["type"] for entry in entries], ["run.started", "run.ended"])
