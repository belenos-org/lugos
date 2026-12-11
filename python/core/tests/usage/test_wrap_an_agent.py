# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Wrap an agent.

Task: wrap an agent, to log, trace, audit or score its runs, and pass the wrapper wherever an agent
goes. `RunnableAgent` is what every consumer of an agent takes: a `name` and the `run` method of
`Agent`. An `Agent`, a traced, audited or scored agent, or a class of your own with that shape fits
it, with no base class to inherit; `agui_handler`, `agui_router`, `scored_agent` and `agent_tool`
take one.
"""

from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    Approvals,
    Budget,
    Conversation,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    RunHandle,
    RunInput,
    RunnableAgent,
    SavePort,
    SerializedRunState,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class HelpDeskModel:
    """A model that answers every model call with the same text, so that the page runs offline."""

    id = "example:help-desk"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the answer."""
        yield TextDeltaPart(delta="Within 14 days.")
        yield FinishPart(finish_reason=FinishReason(unified="stop"))


class Logged:
    """Your wrapper: it logs the input of each run, then runs the agent it wraps."""

    def __init__(self, agent: RunnableAgent, log: list[str]) -> None:
        """Wrap `agent`; append to `log`."""
        self._agent = agent
        self._log = log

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
        """Log the input, then start the run on the wrapped agent with the same options."""
        self._log.append(f"{self.name}: {input}")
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


async def ask(agent: RunnableAgent, question: str) -> object:
    """Return the output of one run of `agent`: a consumer of your own, which takes any agent."""
    return (await agent.run(question).result).output


class WrapAnAgentTest(OfflineAsyncTestCase):
    """Wrap an agent."""

    async def test_wrap(self) -> None:
        """given an agent and a wrapper of it, when a consumer typed with RunnableAgent runs each,
        then both give the agent's output and the wrapper logged its run
        """
        log: list[str] = []
        agent = define_agent(name="help-desk", model=HelpDeskModel(), budget=Budget(max_steps=2))

        plain = await ask(agent, "When are refunds paid?")
        wrapped = await ask(Logged(agent, log), "When are refunds paid?")

        self.assertEqual((plain, wrapped), ("Within 14 days.", "Within 14 days."))
        self.assertEqual(log, ["help-desk: When are refunds paid?"])
