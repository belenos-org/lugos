# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/unit/interrupt-order.test.ts
"""The order of a batch's interrupts (M16, ADR 0020 §2 as amended in T2).

The requests raised while the tools run are listed in tool-call order with the ids drawn for them
in draw order, whatever the order in which the tool calls settle; a `beforeTool` request still
comes first. The reference's `core/test/unit/interrupt-order.test.ts`, written during the pin
window (FR-FU5).
"""

import asyncio
import itertools
import json
from collections.abc import Sequence

from lugos.core import (
    UNSET,
    AgentEvent,
    ApprovalAnswer,
    ApprovalRequest,
    Approved,
    Budget,
    Decision,
    Elicitation,
    Interrupt,
    Interrupted,
    Middleware,
    ModelStreamPart,
    Proceed,
    RunFinished,
    SerializedRunState,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    define_agent,
    event_to_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

FORM = Elicitation(
    message="Which edition?",
    requested_schema={"type": "object", "properties": {"edition": {"type": "integer"}}},
)


class Gates:
    """Gates held by the tool calls until the test opens them, by batch index."""

    def __init__(self, opened: bool = False) -> None:
        """Start with no call held; with `opened`, no call waits."""
        self._opened = opened
        self._held: dict[int, asyncio.Event] = {}
        self._changed = asyncio.Event()

    async def wait(self, at: int) -> None:
        """Hold the call at `at` until the test opens its gate."""
        if self._opened:
            return
        gate = asyncio.Event()
        self._held[at] = gate
        self._changed.set()
        await gate.wait()

    async def holding(self, count: int) -> None:
        """Return once `count` tool calls wait at their gate."""
        while len(self._held) < count:
            self._changed.clear()
            await self._changed.wait()

    def open(self, at: int) -> None:
        """Let the call at `at` go on."""
        self._held[at].set()


def index_of(input: object) -> int:
    """Return the batch index a tool call's input carries."""
    match input:
        case {"at": int(at)}:
            return at
        case _:
            return -1


def tools(gate: Gates) -> list[Tool[object]]:
    """`approve` needs approval, `ask` returns an ask until answered, `look` returns a value."""

    async def needs(input: object, _ctx: ToolContext) -> bool:
        await gate.wait(index_of(input))
        return True

    async def ask(input: object, ctx: ToolContext) -> object:
        await gate.wait(index_of(input))
        return (
            ToolElicitation(elicitation=FORM) if ctx.answer is UNSET else {"answered": ctx.answer}
        )

    async def look(input: object, _ctx: ToolContext) -> object:
        await gate.wait(index_of(input))
        return "seen"

    return [
        Tool(
            name="approve",
            description="Works.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=needs,
            execute=lambda _input, _ctx: "approved",
        ),
        Tool(
            name="ask",
            description="Works.",
            input_schema={"type": "object"},
            effect="read",
            execute=ask,
        ),
        Tool(
            name="look",
            description="Works.",
            input_schema={"type": "object"},
            effect="read",
            execute=look,
        ),
    ]


def batch_of(names: Sequence[str]) -> list[ModelStreamPart]:
    """Return a model reply that calls `names` in order, each with its index as input."""
    return tool_turn(
        [
            (f"c{at}", name, json.dumps({"at": at}, separators=(",", ":")))
            for at, name in enumerate(names)
        ]
    )


async def interrupted(
    names: Sequence[str],
    order: Sequence[int | Sequence[int]],
    middleware: Sequence[Middleware] = (),
) -> tuple[list[AgentEvent], SerializedRunState | None]:
    """Run the batch, its gated tool calls settling in `order`, until the run interrupts.

    A group of indexes in `order` opens its gates at once, so its tool calls settle together.
    """
    groups = [(group,) if isinstance(group, int) else tuple(group) for group in order]
    gate = Gates()
    agent = define_agent(
        name="a",
        model=ScriptedModel([batch_of(names)]),
        tools=tools(gate),
        middleware=middleware,
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    run = agent.run("Go")
    events = asyncio.ensure_future(collect(run))
    await gate.holding(sum(len(group) for group in groups))
    for group in groups:
        for at in group:
            gate.open(at)
        for _ in range(10):
            await asyncio.sleep(0)
    return await events, (await run.result).state


def asked(events: Sequence[AgentEvent]) -> list[tuple[str | None, str]]:
    """Return the tool call id and request id of each `interrupt` event."""
    return [
        (
            None if event.request.call is None else event.request.call.call_id,
            event.request.request_id,
        )
        for event in events
        if isinstance(event, Interrupted)
    ]


async def resumed(state: SerializedRunState | None) -> list[AgentEvent]:
    """Resume an interrupted run, answering every request approved, with content for an ask."""
    assert state is not None, "the run did not interrupt"
    approvals: dict[str, ApprovalAnswer] = {
        request.request_id: Approved(content={"edition": 2})
        if request.elicitation is not None
        else Approved()
        for request in state.approvals
    }
    agent = define_agent(
        name="a",
        model=ScriptedModel([text_turn(["Done."])]),
        tools=tools(Gates(opened=True)),
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds("resumed-"),
    )
    return await collect(agent.run(resume=state, approvals=approvals))


def text_of(events: Sequence[AgentEvent], state: SerializedRunState | None) -> str:
    """Return the JSON text of a run's events and saved state, to compare them byte for byte."""
    saved = None if state is None else run_state_to_json(state)
    return json.dumps([[event_to_json(event) for event in events], saved])


class InterruptOrderTest(OfflineAsyncTestCase):
    """The order of a batch's interrupts."""

    async def test_tool_phase_requests_in_call_order(self) -> None:
        """FR-FU3: given a batch of three tool calls whose calls 0 and 2 raise a request while the
        tools run (two needsApproval tools, two returned asks, a needsApproval on call 0 and a
        returned ask on call 2), each settling in every one of the six completion orders through
        gated tools, when the run interrupts, then the interrupt events, approvals and
        pendingToolCalls list call 0 before call 2 with the first-drawn id on call 0, the state and
        events are byte-identical across the six orders, and a resume that answers both by id runs
        to its end
        """
        for names in (
            ("approve", "look", "approve"),
            ("ask", "look", "ask"),
            ("approve", "look", "ask"),
        ):
            with self.subTest(names=names):
                runs = [
                    await interrupted(names, order) for order in itertools.permutations((0, 1, 2))
                ]
                events, state = runs[0]
                # id-1 is the run's, id-2 the model call's: the two requests draw id-3, then id-4.
                self.assertEqual(asked(events), [("c0", "id-3"), ("c2", "id-4")])
                assert state is not None
                self.assertEqual(
                    [None if r.call is None else r.call.call_id for r in state.approvals],
                    ["c0", "c2"],
                )
                self.assertEqual([call.call_id for call in state.pending_tool_calls], ["c0", "c2"])
                for other_events, other_state in runs:
                    self.assertEqual(text_of(other_events, other_state), text_of(events, state))
                done = await resumed(state)
                self.assertEqual(done[-1], RunFinished(stop_reason="end", output="Done."))

    async def test_tool_calls_settling_together(self) -> None:
        """FR-FU3: given the same three batches whose gated tool calls settle together, every gate
        opened at once in each of the six orders, and one gate then the other two at once, and two
        at once then the third, when the run interrupts, then call 0 gets the first-drawn id and
        the state and events are byte-identical to those of the tool calls settling one at a time
        """
        for names in (
            ("approve", "look", "approve"),
            ("ask", "look", "ask"),
            ("approve", "look", "ask"),
        ):
            events, state = await interrupted(names, (0, 1, 2))
            self.assertEqual(asked(events), [("c0", "id-3"), ("c2", "id-4")])
            for a, b, c in itertools.permutations((0, 1, 2)):
                for order in (((a, b, c),), (a, (b, c)), ((a, b), c)):
                    with self.subTest(names=names, order=order):
                        together = await interrupted(names, order)
                        self.assertEqual(text_of(*together), text_of(events, state))

    async def test_before_tool_request_first(self) -> None:
        """FR-FU3: given a batch with a beforeTool interrupt on call 2 and a needsApproval on call
        0, and a batch with one request, when each interrupts in every completion order, then the
        beforeTool request comes first with the id drawn at its consult and the single request
        keeps its id, as before
        """

        def hold_last(_ctx: StepContext, call: ToolCall) -> Decision:
            return Interrupt(reason="May I?") if call.call_id == "c2" else Proceed()

        for order in itertools.permutations((0, 1)):
            with self.subTest(order=order):
                mixed, _ = await interrupted(
                    ("approve", "look", "look"), order, [Middleware(before_tool=hold_last)]
                )
                self.assertEqual(asked(mixed), [("c2", "id-3"), ("c0", "id-4")])
                _, single = await interrupted(("approve", "look"), order)
                assert single is not None
                self.assertEqual(
                    single.approvals,
                    (
                        ApprovalRequest(
                            request_id="id-3",
                            reason="approve needs approval",
                            call=ToolCall(call_id="c0", name="approve", input='{"at":0}'),
                            effect="write",
                        ),
                    ),
                )
