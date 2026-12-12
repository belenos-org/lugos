# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What a `before_tool` hook decides about a tool call at recovery.

ADR 0008, section 5, amended on 12 December 2026: the hook is asked again, and its answer may have
changed, for example a quota.
"""

from collections.abc import Callable, Sequence
from typing import Never

from lugos.core import (
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    Approved,
    Budget,
    Decision,
    Denied,
    Deny,
    FinishPart,
    FinishReason,
    Guide,
    Interrupt,
    JsonValue,
    Middleware,
    ModelStreamPart,
    OutcomeUnknown,
    Proceed,
    RunFailed,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    DurableRuns,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.durable import Dying, consume, until_halted
from ..support.runs import MovableClock, collect, interrupts, text_turn

CALL: Sequence[ModelStreamPart] = [
    ToolCall(call_id="c1", name="pay", input='{"n":1}'),
    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
]
DENY, GUIDE, ASK = Deny(reason="quota"), Guide(feedback="quota"), Interrupt(reason="quota")
UNKNOWN: JsonValue = {"code": "tool_outcome_unknown", "message": "quota"}
DENIED: JsonValue = {"code": "denied", "message": "quota"}


class Recovery:
    """A run whose first process dies right after its first save at `dies`.

    Each later process recovers or resumes it, with a hook that now answers `decide`.
    """

    def __init__(self, decide: Callable[[], Decision], *, idempotent: bool = False) -> None:
        """Keep the hook's later answer."""
        self._decide, self._idempotent = decide, idempotent
        self._clock = MovableClock(1_000)
        self._store = memory_approval_store()
        runs = DurableRuns(store=memory_run_store(), ids=sequential_ids("lease-"), lease_ms=1_000)
        self._desk = create_approvals(store=self._store, clock=self._clock, runs=runs)
        self._ids = sequential_ids("id-")
        self.ran: list[JsonValue] = []

    def _agent(
        self, decide: Callable[[], Decision], turns: Sequence[Sequence[ModelStreamPart]]
    ) -> Agent:
        def pay(input: JsonValue, _ctx: ToolContext) -> object:
            self.ran.append(input)
            return "paid"

        tool: Tool[JsonValue] = Tool(
            name="pay",
            description="Pays.",
            input_schema={"type": "object"},
            effect="external",
            idempotent=self._idempotent,
            execute=pay,
        )
        tools: list[Tool[Never]] = [tool]
        return define_agent(
            name="a",
            model=fake_model(turns),
            middleware=[Middleware(before_tool=lambda _ctx, _call: decide())],
            tools=tools,
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=self._ids,
        )

    async def start(self, dies: str) -> None:
        """Run the first process, whose hook proceeds, up to its death."""
        port = Dying(self._desk.durable_run(), lambda save: getattr(save, "point", None) == dies)
        run = self._agent(Proceed, [CALL, text_turn("ok")]).run("go", durable=port)
        await until_halted(port, consume(run))

    async def process(self) -> tuple[list[JsonValue], list[str]]:
        """Run one more process to its end: what the model reads of the call, the run's error."""
        self._clock.set(self._clock.now() + 2_000)
        ready = await self._desk.resume_options("id-1")
        assert isinstance(ready, ResumeReady), ready
        agent = self._agent(self._decide, [text_turn("ok")])
        events = await collect(
            agent.run(resume=ready.resume, approvals=ready.approvals, durable=ready.durable)
        )
        if interrupts(events):
            await self._desk.record(events, RecordOptions(assignees=["u"], ttl_ms=10**9))
        return (
            [event.result.output for event in events if isinstance(event, ToolResultReported)],
            [event.error.message for event in events if isinstance(event, RunFailed)],
        )

    async def questions(self) -> Sequence[ApprovalRecord]:
        """Return the pending requests."""
        return await self._store.pending_for("u")

    async def answer(self, given: ApprovalAnswer) -> str:
        """Answer the pending request and return the outcome's kind."""
        [asked] = await self.questions()
        answered = await self._desk.answer(asked.request_id, AnswerInput(actor="u", answer=given))
        return answered.kind


async def recovered(dies: str, decision: Decision, *, idempotent: bool = False) -> Recovery:
    """Return a run whose first process died at `dies`, and whose hook now gives `decision`."""
    run = Recovery(lambda: decision, idempotent=idempotent)
    await run.start(dies)
    return run


class BeforeToolAfterCrashTest(OfflineAsyncTestCase):
    """A `before_tool` hook asked again at recovery."""

    async def test_a_refusal_of_a_begun_call(self) -> None:
        """given a call that had begun, idempotent or not, when the hook denies it or answers in
        its place, then the model reads tool_outcome_unknown with its words and the call does not
        run
        """
        for idempotent in (False, True):
            for decision in (DENY, GUIDE):
                with self.subTest(idempotent=idempotent, decision=decision):
                    run = await recovered("begin", decision, idempotent=idempotent)
                    self.assertEqual((await run.process(), run.ran), (([UNKNOWN], []), []))

    async def test_a_question_about_a_begun_call(self) -> None:
        """given a call that had begun, idempotent or not, when the hook interrupts, then its
        question carries outcome_unknown and takes no edited input, a denial gives
        tool_outcome_unknown and an approval runs the call once with its input
        """
        for idempotent in (False, True):
            with self.subTest(idempotent=idempotent):
                run = await recovered("begin", ASK, idempotent=idempotent)
                self.assertEqual(await run.process(), ([], []))
                [asked] = await run.questions()
                self.assertEqual(
                    (asked.request_reason, asked.input, asked.outcome_unknown),
                    ("quota", {"n": 1}, OutcomeUnknown(key="id-1:1:0")),
                )
                self.assertEqual(await run.answer(Approved(input={"n": 2})), "invalid")
                self.assertEqual(await run.answer(Denied(reason="quota")), "ok")
                self.assertEqual((await run.process(), run.ran), (([UNKNOWN], []), []))

                run = await recovered("begin", ASK, idempotent=idempotent)
                await run.process()
                self.assertEqual(await run.answer(Approved()), "ok")
                self.assertEqual((await run.process(), run.ran), ((["paid"], []), [{"n": 1}]))

    async def test_a_saved_outcome_stands(self) -> None:
        """given a call whose outcome was saved, when the hook denies it, answers in its place or
        interrupts, then the saved outcome is used, with no question and no second run
        """
        for decision in (DENY, GUIDE, ASK):
            with self.subTest(decision=decision):
                run = await recovered("settle", decision)
                self.assertEqual((await run.process(), run.ran), ((["paid"], []), [{"n": 1}]))
                self.assertEqual(list(await run.questions()), [])

    async def test_a_call_that_had_not_begun(self) -> None:
        """given a call that had not begun, when the hook denies it or a human denies its question,
        then the model reads denied, as with no crash
        """
        run = await recovered("reply", DENY)
        self.assertEqual(await run.process(), ([DENIED], []))
        run = await recovered("reply", ASK)
        await run.process()
        self.assertIsNone((await run.questions())[0].outcome_unknown)
        await run.answer(Denied(reason="quota"))
        self.assertEqual(await run.process(), ([DENIED], []))

    async def test_a_hook_that_fails(self) -> None:
        """given a call that had begun, when the hook raises, then the run ends with its error: the
        call does not run and the model reads nothing about it
        """

        def fails() -> Decision:
            raise RuntimeError("no quota service")

        run = Recovery(fails)
        await run.start("begin")
        self.assertEqual((await run.process(), run.ran), (([], ["no quota service"]), []))
