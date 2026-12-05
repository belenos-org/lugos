# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The approval interop case both ways (FR-LANG31), over the reference's `approve-later` fixture.

The reference's store JSON is what a reference process wrote, and a store JSON equal to it
canonically is one a reference process reads back as its own. One way, the reference records the
interrupt, and Python answers, claims and resumes the run to its end. The other way, Python
records the reference's interrupt events in an empty store and answers, and each store it leaves,
and the resume options it gives, are the reference's own, so the reference resumes the run from
it.
"""

from lugos.core import Budget, JsonValue, RunStarted, Tool, ToolContext, define_agent
from lugos.hitl import (
    MemoryApprovalStore,
    ResumeReady,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock, sequential_ids

from ..support.desk import (
    events_from_json,
    input_from_json,
    options_from_json,
    readiness_json,
    steps_of,
)
from ..support.runs import collect, stop_reason_of, text_turn

_, STEPS = steps_of("approve-later.json")


def field(index: int, name: str) -> JsonValue:
    """Return a field of a step's parsed call, or the step's own field."""
    step = STEPS[index]
    call = step["call"]
    assert isinstance(call, dict)
    return call[name] if name in call else step[name]


def store_at(index: int) -> str:
    """Return the reference's store after step `index`, canonically."""
    return canonical(STEPS[index]["store"])


def now_at(index: int) -> int:
    """Return the time of step `index`."""
    now = STEPS[index]["now"]
    assert isinstance(now, int)
    return now


async def answer_steps(test: OfflineAsyncTestCase, store: MemoryApprovalStore) -> None:
    """Answer sup-3 and sup-4 as the reference's steps 3 and 7 do; each store is the reference's."""
    for index in (3, 7):
        request_id = field(index, "requestId")
        assert isinstance(request_id, str)
        desk = create_approvals(store=store, clock=fixed_clock(now_at(index)))
        await desk.answer(request_id, input_from_json(field(index, "input")))
        test.assertEqual(canonical(store.to_json()), store_at(index), f"step {index}")


class ApprovalInteropTest(OfflineAsyncTestCase):
    """The approval interop case both ways."""

    async def test_reference_records(self) -> None:
        """FR-LANG31: the reference records; Python answers sup-3 and sup-4 as the reference's
        steps do, claims the run, and resumes it with a Python agent: the approved save_note runs,
        the denied notify does not
        """
        store = MemoryApprovalStore.from_json(STEPS[0]["store"])
        await answer_steps(self, store)
        desk = create_approvals(store=store, clock=fixed_clock(7_200))
        ready = await desk.resume_options("sup-1", agent="support")
        self.assertEqual(canonical(readiness_json(ready)), canonical(STEPS[10]["outcome"]))
        assert isinstance(ready, ResumeReady)

        saved: list[tuple[str, JsonValue]] = []

        def recording(name: str) -> Tool[JsonValue]:
            def execute(input: JsonValue, _ctx: ToolContext) -> JsonValue:
                saved.append((name, input))
                return f"{name} done"

            return Tool(
                name=name,
                description=f"Runs {name}.",
                input_schema={"type": "object"},
                effect="external",
                needs_approval=True,
                execute=execute,
            )

        support = define_agent(
            name="support",
            model=fake_model([text_turn("Noted.")]),
            tools=[recording("save_note"), recording("notify")],
            budget=Budget(max_steps=4),
            clock=fixed_clock(7_200),
            ids=sequential_ids("py-"),
        )
        events = await collect(support.run(resume=ready.resume, approvals=ready.approvals))
        self.assertEqual(stop_reason_of(events), "end")
        self.assertEqual(saved, [("save_note", {"text": "Refunded."})])
        self.assertIn("sup-1", [event.run_id for event in events if isinstance(event, RunStarted)])

    async def test_python_records(self) -> None:
        """FR-LANG31: Python records the reference's interrupt events in an empty store and
        answers them: each store it leaves, and the resume options it gives the reference's agent,
        are the reference's own
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=fixed_clock(5_000))
        await desk.record(
            events_from_json(field(0, "events")), options_from_json(field(0, "options"))
        )
        self.assertEqual(canonical(store.to_json()), store_at(0))
        await answer_steps(self, store)
        desk = create_approvals(store=store, clock=fixed_clock(7_200))
        ready = await desk.resume_options("sup-1", agent="support")
        self.assertEqual(canonical(readiness_json(ready)), canonical(STEPS[10]["outcome"]))
        self.assertEqual(canonical(store.to_json()), store_at(10))
