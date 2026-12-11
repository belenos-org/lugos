# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`agent_tool`'s child may be any agent that runs like one, such as a hand-written wrapper (review
2026-12-11, quality-py-01). pyright strict checks the call below.
"""

from lugos.core import (
    AbortSignal,
    Agent,
    Approvals,
    Budget,
    Conversation,
    FinishPart,
    FinishReason,
    IdGen,
    ModelPort,
    ModelStreamPart,
    RunHandle,
    RunInput,
    SavePort,
    SerializedRunState,
    TextDeltaPart,
    ToolCall,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import agent_tool


def answer(text: str) -> list[ModelStreamPart]:
    """Return a reply that answers `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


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


class WrappedChildTest(OfflineAsyncTestCase):
    """agent_tool's child may be any agent that runs like one."""

    async def test_wrapped_child(self) -> None:
        """given an agent_tool whose child is a hand-written wrapper, when the parent calls it,
        then the child's output is the tool's value and the wrapper saw the child's run
        """
        children: list[Counted] = []

        def billing(ids: IdGen) -> Counted:
            child = Counted(
                define_agent(
                    name="billing",
                    model=fake_model([answer("Order 7 refunded.")]),
                    budget=Budget(max_steps=2),
                    ids=ids,
                )
            )
            children.append(child)
            return child

        support = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="p1", name="billing", input='{"task":"Refund order 7."}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    answer("Done."),
                ]
            ),
            tools=[
                agent_tool(
                    name="billing",
                    description="Handles a billing task.",
                    effect="write",
                    child=billing,
                )
            ],
            budget=Budget(max_steps=3),
        )

        handle = support.run("Refund order 7.")
        events = [event async for event in handle]
        result = await handle.result

        self.assertEqual(result.stop_reason, "end")
        self.assertEqual([child.runs for child in children], [1])
        results = [event.result for event in events if isinstance(event, ToolResultReported)]
        self.assertEqual(
            [(each.kind, each.output) for each in results], [("value", "Order 7 refunded.")]
        )
