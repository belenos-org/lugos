# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/approval-effect.test.ts
"""Approval requests carry the tool's effect, and records keep the request's own reason: FR-H8.

ADR 0006, section 9; through agent runs, the reference memory store and the shared contract.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Never

from lugos.core import (
    AgentEvent,
    ApprovalRequest,
    Budget,
    Effect,
    Interrupt,
    JsonValue,
    Middleware,
    ModelStreamPart,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import (
    OfflineAsyncTestCase,
    approval_store_contract,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.contracts import DroppingStore, failing
from ..support.runs import collect, interrupts, text_turn, tool_turn


def tool(name: str, effect: Effect, needs_approval: bool) -> Tool[JsonValue]:
    """Return a tool that answers `<name> done`."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        return f"{name} done"

    return Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect=effect,
        needs_approval=needs_approval,
        execute=execute,
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Interruption:
    """A run's events and its first request."""

    events: list[AgentEvent]
    request: ApprovalRequest


async def interrupt_of(
    prefix: str,
    tools: Sequence[Tool[Never]],
    turn: Sequence[ModelStreamPart],
    middleware: Middleware,
) -> Interruption:
    """Return the interrupt of a run of a fresh agent with ids `<prefix>N`."""
    agent = define_agent(
        name="assistant",
        model=fake_model([turn]),
        tools=tools,
        middleware=[middleware],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0),
        ids=sequential_ids(prefix),
    )
    events = await collect(agent.run("Do it."))
    return Interruption(events=events, request=interrupts(events)[0].request)


def check_lookup(_ctx: StepContext, _call: ToolCall) -> Interrupt:
    """Interrupt before the lookup."""
    return Interrupt(reason="Check the lookup first.")


def confirm(_ctx: StepContext) -> Interrupt:
    """Interrupt before the model call."""
    return Interrupt(reason="Confirm before answering.")


class RecordTest(OfflineAsyncTestCase):
    """record."""

    async def test_effect_and_reason(self) -> None:
        """FR-H8: given a tool with effect write that needs approval, a beforeTool interrupt with a
        reason on a call to a read tool, and a beforeModel interrupt with a reason, when the runs
        interrupt and record stores them, then the requests have effect write, read and none, each
        record has that effect and requestReason equal to the request's reason, and
        approvalStoreContract passes on memoryApprovalStore and fails on a planted store that drops
        either field
        """
        write = await interrupt_of(
            "write-", [tool("save_note", "write", True)], tool_turn("save_note"), Middleware()
        )
        read = await interrupt_of(
            "read-",
            [tool("lookup", "read", False)],
            tool_turn("lookup"),
            Middleware(before_tool=check_lookup),
        )
        model = await interrupt_of(
            "model-", [], text_turn("Hello."), Middleware(before_model=confirm)
        )
        self.assertEqual(
            (write.request.reason, write.request.effect), ("save_note needs approval", "write")
        )
        self.assertEqual(
            (read.request.reason, read.request.effect), ("Check the lookup first.", "read")
        )
        self.assertEqual(
            (model.request.reason, model.request.effect), ("Confirm before answering.", None)
        )

        store = memory_approval_store()
        approvals = create_approvals(store=store, clock=fixed_clock(1_000))
        for run, effect in ((write, "write"), (read, "read"), (model, None)):
            await approvals.record(run.events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
            record = await store.get(run.request.request_id)
            assert record is not None
            self.assertEqual(record.effect, effect)
            self.assertEqual(record.request_reason, run.request.reason)

        cases = approval_store_contract(memory_approval_store)
        self.assertEqual(await failing(cases), [])
        kept = [
            case.name
            for case in cases
            if case.name.startswith("put: keeps the effect and the requestReason")
        ]
        self.assertEqual(len(kept), 1)
        for field in ("effect", "request_reason"):
            planted = await failing(approval_store_contract(lambda f=field: DroppingStore(f)))
            self.assertIn(kept[0], planted, field)
