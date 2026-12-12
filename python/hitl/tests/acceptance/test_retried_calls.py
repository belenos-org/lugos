# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What a question about a tool call keeps when the call runs again.

ADR 0008, section 4, amended on 12 December 2026: the input a human edited, and that an earlier
attempt may have run. Each run goes from process to process through the desk, over the same stores.
"""

from collections.abc import Sequence
from typing import Never

from lugos.core import (
    AgentEvent,
    ApprovalAnswer,
    ApprovalRecord,
    Approved,
    Budget,
    Denied,
    Elicitation,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    RunStarted,
    SavePort,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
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

FORM = Elicitation(
    message="Sure?",
    requested_schema={
        "type": "object",
        "properties": {"ok": {"type": "boolean"}},
        "required": ["ok"],
    },
)
CALL: Sequence[ModelStreamPart] = [
    ToolCall(call_id="c1", name="pay", input='{"n":1}'),
    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
]
EDIT = Approved(input={"n": 2})
FILLED = Approved(content={"ok": True})
DECLINED = Denied(action="decline")
UNKNOWN: JsonValue = {"code": "tool_outcome_unknown", "message": "declined"}


class Lab:
    """One run of one `pay` tool, resumed process after process over the same stores."""

    def __init__(
        self, *, durable: bool = True, idempotent: bool = False, asks: int = 0, gated: bool = True
    ) -> None:
        """Keep the case: `asks` is how many of the first attempts return a form."""
        self._durable, self._asks = durable, asks
        self._clock = MovableClock(1_000)
        self._store = memory_approval_store()
        runs = DurableRuns(store=memory_run_store(), ids=sequential_ids("lease-"), lease_ms=1_000)
        self._desk = create_approvals(store=self._store, clock=self._clock, runs=runs)
        self._plain = create_approvals(store=self._store, clock=self._clock)
        self._ids = sequential_ids("id-")
        self._run_id = ""
        self.ran: list[JsonValue] = []
        self.results: list[JsonValue] = []
        pay: Tool[JsonValue] = Tool(
            name="pay",
            description="Pays.",
            input_schema={"type": "object"},
            effect="external",
            needs_approval=gated,
            idempotent=idempotent,
            execute=self._pay,
        )
        self._tools: list[Tool[Never]] = [pay]

    def _pay(self, input: JsonValue, _ctx: ToolContext) -> object:
        self.ran.append(input)
        return ToolElicitation(elicitation=FORM) if len(self.ran) <= self._asks else "paid"

    async def process(self, *, dies: bool = False) -> None:
        """Start or resume the run in one process, which dies after its begin when `dies`."""
        first = self._run_id == ""
        turns = [CALL, text_turn("ok")] if first else [text_turn("ok")]
        agent = define_agent(
            name="a",
            model=fake_model(turns),
            tools=self._tools,
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=self._ids,
        )
        desk = self._desk if self._durable else self._plain
        if first:
            port: SavePort | None = self._desk.durable_run() if self._durable else None
            mortal = None if port is None else Dying(port, lambda save: dies and is_begin(save))
            run = agent.run("go", durable=mortal)
        else:
            self._clock.set(self._clock.now() + 2_000)
            ready = await desk.resume_options(self._run_id)
            assert isinstance(ready, ResumeReady), ready
            port = ready.durable
            mortal = None if port is None else Dying(port, lambda save: dies and is_begin(save))
            run = agent.run(resume=ready.resume, approvals=ready.approvals, durable=mortal)

        if dies and mortal is not None:
            self._run_id = self._run_id or "id-1"
            await until_halted(mortal, consume(run))
            return
        events = await collect(run)
        self._note(events)
        if interrupts(events):
            await desk.record(events, RecordOptions(assignees=["u"], asker="u", ttl_ms=10**9))

    def _note(self, events: Sequence[AgentEvent]) -> None:
        for event in events:
            if isinstance(event, RunStarted):
                self._run_id = event.run_id
            if isinstance(event, ToolResultReported):
                self.results.append(event.result.output)

    async def question(self) -> ApprovalRecord:
        """Return the pending request."""
        return (await self._store.pending_for("u"))[0]

    async def answer(self, given: ApprovalAnswer) -> None:
        """Answer the pending request."""
        asked = await self.question()
        answered = await self._desk.answer(asked.request_id, AnswerInput(actor="u", answer=given))
        assert answered.kind == "ok", answered


def is_begin(save: object) -> bool:
    """Tell whether a save is a call's begin."""
    return getattr(save, "point", None) == "begin"


class EditedInputTest(OfflineAsyncTestCase):
    """An edited input."""

    async def test_reaches_the_approved_retry_after_one_and_two_crashes(self) -> None:
        """given a call approved with an edited input, when the process dies after the begin, once
        then twice, and each question about its unknown outcome is approved, then every question
        shows the edited input and the call runs with it, once
        """
        for crashes in (1, 2):
            with self.subTest(crashes=crashes):
                lab = Lab()
                await lab.process()
                await lab.answer(EDIT)
                asked: list[object] = []
                for _ in range(crashes):
                    await lab.process(dies=True)
                    await lab.process()
                    asked.append((await lab.question()).input)
                    await lab.answer(Approved())
                await lab.process()
                self.assertEqual(
                    (asked, lab.ran, lab.results),
                    (
                        [{"n": 2}] * crashes,
                        [{"n": 2}],
                        [{"editedInput": {"n": 2}, "output": "paid"}],
                    ),
                )

    async def test_reaches_an_idempotent_call_run_again_by_the_recovery(self) -> None:
        """given an idempotent call approved with an edited input, when the process dies after the
        begin, then the recovery runs it again with the edited input
        """
        lab = Lab(idempotent=True)
        await lab.process()
        await lab.answer(EDIT)
        await lab.process(dies=True)
        await lab.process()
        self.assertEqual(lab.ran, [{"n": 2}])

    async def test_reaches_the_call_after_the_form_it_returned(self) -> None:
        """given a call approved with an edited input that returns a form, with and without runs,
        when the form is answered, then the form shows the edited input and the call runs again
        with it
        """
        for durable in (True, False):
            with self.subTest(durable=durable):
                lab = Lab(durable=durable, asks=1)
                await lab.process()
                await lab.answer(EDIT)
                await lab.process()
                asked = (await lab.question()).input
                await lab.answer(FILLED)
                await lab.process()
                self.assertEqual((asked, lab.ran), ({"n": 2}, [{"n": 2}, {"n": 2}]))


class EarlierEffectTest(OfflineAsyncTestCase):
    """A possible earlier effect."""

    async def test_a_declined_form_says_that_the_call_may_have_run(self) -> None:
        """given a call that may have run and runs again, after an approved question or because it
        is idempotent, when it returns a form and the human declines it, then the model reads
        tool_outcome_unknown
        """
        for idempotent in (False, True):
            with self.subTest(idempotent=idempotent):
                lab = Lab(idempotent=idempotent, asks=1, gated=False)
                await lab.process(dies=True)
                await lab.process()
                if not idempotent:
                    await lab.answer(Approved())
                    await lab.process()
                await lab.answer(DECLINED)
                await lab.process()
                self.assertEqual(lab.results, [UNKNOWN])

    async def test_a_filled_form_runs_the_call_again(self) -> None:
        """given the same form, when the human fills it in, then the call runs again with the
        answer
        """
        lab = Lab(asks=1, gated=False)
        await lab.process(dies=True)
        await lab.process()
        await lab.answer(Approved())
        await lab.process()
        asked = await lab.question()
        self.assertEqual(asked.elicitation, FORM)
        self.assertEqual(asked.outcome_unknown and asked.outcome_unknown.key, "id-1:1:0")
        await lab.answer(FILLED)
        await lab.process()
        self.assertEqual((lab.ran, lab.results), ([{"n": 1}, {"n": 1}], ["paid"]))

    async def test_a_declined_form_denies_when_nothing_crashed(self) -> None:
        """given a call that returned a form with no crash, once or twice, when the human declines
        the last form, then the model reads denied
        """
        for forms in (1, 2):
            with self.subTest(forms=forms):
                lab = Lab(asks=forms, gated=False)
                await lab.process()
                for _ in range(1, forms):
                    await lab.answer(FILLED)
                    await lab.process()
                await lab.answer(DECLINED)
                await lab.process()
                self.assertEqual(lab.results, [{"code": "denied", "message": "declined"}])
