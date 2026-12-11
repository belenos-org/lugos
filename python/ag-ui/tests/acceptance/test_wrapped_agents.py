# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`agui_handler` and `agui_router` take any agent that runs like one, such as a hand-written
wrapper; a traced agent is served in lugos.otel's tests (review 2026-12-11, quality-py-01). pyright
strict checks the calls below.
"""

import json

from lugos.ag_ui import AguiStart, AguiStartContext, agui_handler, agui_router
from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    Approvals,
    Budget,
    Conversation,
    FinishPart,
    FinishReason,
    HttpRequest,
    JsonValue,
    ModelPort,
    ModelStreamPart,
    RunHandle,
    RunInput,
    SavePort,
    SerializedRunState,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Hi."),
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


def greeter() -> Agent:
    """Return an agent that answers once."""
    return define_agent(name="greeter", model=fake_model([ANSWER]), budget=Budget(max_steps=2))


def _hello(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Hello")


def posted() -> HttpRequest:
    """Return the POST of a new run to the greeter."""
    body: dict[str, JsonValue] = {"threadId": "thread-1", "runId": "run-1", "messages": []}
    return HttpRequest(
        url="http://localhost/agents/greeter/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps(body).encode(),
    )


class WrappedAgentsTest(OfflineAsyncTestCase):
    """agui_handler and agui_router take any agent that runs like one."""

    async def test_handler_and_router(self) -> None:
        """given a hand-written wrapper served by agui_handler and by agui_router, when a run is
        posted to each, then each stream ends with RUN_FINISHED and the wrapper saw both runs
        """
        counted = Counted(greeter())
        handler = agui_handler(agent=counted, start=_hello)
        routed = Counted(greeter())
        router = agui_router(agents={"greeter": routed}, start=_hello)

        for serve in (handler, router):
            response = await serve(posted(), AbortController().signal)
            text = b"".join([chunk async for chunk in response.body]).decode()
            last = json.loads(text.strip().split("\n\n")[-1][len("data: ") :])
            self.assertEqual(last["type"], "RUN_FINISHED")
        self.assertEqual((counted.runs, routed.runs), (1, 1))
