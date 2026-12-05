# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/kill-points.test.ts
"""The outer acceptance checks of M5 (ADR 0008, section 11).

A run killed or paused at every boundary of the scenario is recovered by a second process through
the desk, with at most one execution per idempotency key and per approval.
"""

import asyncio
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from lugos.core import (
    Agent,
    AgentEvent,
    ApprovalRecord,
    Approved,
    Conversation,
    Denied,
    ErrorEnd,
    Interrupted,
    OutcomeUnknown,
    RunEnd,
    StopEnd,
    message_to_json,
)
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    DurableRuns,
    RecordOptions,
    ResumeEnded,
    ResumePending,
    ResumeReady,
    ResumeUnavailable,
    ResumeUnrecorded,
    create_approvals,
)
from lugos.testing import OfflineAsyncTestCase, sequential_ids

from ..support.kill_points import (
    AGENT,
    ANSWER,
    INPUT,
    THREAD,
    Boundary,
    Consumed,
    Database,
    Process,
    Stop,
    World,
    consume,
    exchanges_of,
    first_of,
    outcome_of,
    read_record,
    recorded_runs,
    scenario_agent,
    summed_usage,
    until_end_or_halt,
)
from ..support.runs import MovableClock, interrupts

LEASE_MS = 1_000
RECORDING = RecordOptions(assignees=["editor"], ttl_ms=600_000)
UNCRASHED: RunEnd = StopEnd(stop_reason="end", output=ANSWER)

Sweep = Literal["approved", "denied"]
Read = Literal["run", "ended", "restarted"]


@dataclass(kw_only=True)
class Setting:
    """One test world: the JSON database, the world outside, the clock, and every execution."""

    publish_needs_approval: bool = False
    db: Database = field(default_factory=Database)
    world: World = field(default_factory=World)
    clock: MovableClock = field(default_factory=lambda: MovableClock(0))
    executions: list[list[AgentEvent]] = field(default_factory=lambda: [])
    unknown: dict[Sweep, int] = field(default_factory=lambda: {"approved": 0, "denied": 0})
    """Unknown-outcome requests answered, by answer."""
    processes: list[Process] = field(default_factory=lambda: [])
    tasks: list[asyncio.Task[object]] = field(default_factory=lambda: [])
    """Every background task, cancelled when the test world is done."""

    async def close(self) -> None:
        """Cancel what killed or paused processes left pending."""
        for process in self.processes:
            process.end()
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


@dataclass(frozen=True, slots=True, kw_only=True)
class Proc:
    """A process with its own agent ids (`p<n>-`), lease ids (`p<n>-lease-`) and desk."""

    number: int
    process: Process
    desk: ApprovalDesk
    agent: Agent


def process_in(world: Setting, stop: Stop | None = None) -> Proc:
    """Start a process in the world."""
    process = Process(world.db, world.world, stop)
    world.processes.append(process)
    number = len(world.processes)
    desk = create_approvals(
        store=process.approvals,
        clock=world.clock,
        runs=DurableRuns(
            store=process.runs, ids=sequential_ids(f"p{number}-lease-"), lease_ms=LEASE_MS
        ),
    )
    agent = scenario_agent(
        process,
        clock=world.clock,
        ids=sequential_ids(f"p{number}-"),
        publish_needs_approval=world.publish_needs_approval,
    )
    return Proc(number=number, process=process, desk=desk, agent=agent)


def track(world: Setting, run: Consumed) -> Consumed:
    """Keep the run's task for `close`, and its events among the executions."""
    world.tasks.append(run.done)
    world.executions.append(run.events)
    return run


def new_run(world: Setting, proc: Proc) -> tuple[str, Consumed]:
    """Start the scenario's new run in a process; its run id is `p<n>-1`."""
    durable = proc.process.durable(proc.desk.durable_run())
    run = consume(
        proc.agent.run(
            INPUT,
            conversation=Conversation(store=proc.process.conversations, id=THREAD),
            durable=durable,
        )
    )
    return f"p{proc.number}-1", track(world, run)


def resumed(world: Setting, proc: Proc, ready: ResumeReady) -> Consumed:
    """Resume a ready run in a process."""
    assert ready.durable is not None
    run = consume(
        proc.agent.run(
            resume=ready.resume,
            approvals=ready.approvals,
            durable=proc.process.durable(ready.durable),
            conversation=Conversation(store=proc.process.conversations),
        )
    )
    return track(world, run)


Asked = tuple[str, OutcomeUnknown | None]


def of_events(asked: Sequence[Interrupted]) -> list[Asked]:
    """Return the request id and unknown outcome of each interrupt."""
    return [(event.request.request_id, event.request.outcome_unknown) for event in asked]


def of_records(records: Sequence[ApprovalRecord]) -> list[Asked]:
    """Return the request id and unknown outcome of each record."""
    return [(record.request_id, record.outcome_unknown) for record in records]


async def answer(world: Setting, proc: Proc, records: Sequence[Asked], sweep: Sweep) -> None:
    """Answer recorded requests: tool approvals approved, unknown outcomes as the sweep says."""
    for request_id, outcome_unknown in records:
        decision: Sweep = "approved" if outcome_unknown is None else sweep
        if outcome_unknown is not None:
            world.unknown[decision] += 1
        given = Approved() if decision == "approved" else Denied(reason="Check the site first.")
        answered = await proc.desk.answer(request_id, AnswerInput(actor="editor", answer=given))
        assert answered.kind == "ok", answered


@dataclass(frozen=True, slots=True, kw_only=True)
class End:
    """How the second process ended a run: its id, its outcome and how it was read."""

    run_id: str
    outcome: RunEnd | None
    read: Read


async def recover(world: Setting, proc: Proc, first: str, sweep: Sweep) -> End:
    """Act on `desk.resume_options` until the run ends, as ADR 0008, section 11, says."""
    run_id = first
    for _ in range(8):
        ready = await proc.desk.resume_options(run_id, agent=AGENT)
        match ready:
            case ResumeReady():
                events = await resumed(world, proc, ready).done
                asked = interrupts(events)
                if not asked:
                    return End(run_id=run_id, outcome=outcome_of(events), read="run")
                await proc.desk.record(asked, RECORDING)
                await answer(world, proc, of_events(asked), sweep)
            case ResumePending():
                await answer(world, proc, of_records(ready.pending), sweep)
            case ResumeEnded():
                return End(run_id=run_id, outcome=ready.end, read="ended")
            case ResumeUnrecorded():
                await proc.desk.record(ready.requests, RECORDING)
            case ResumeUnavailable(reason="missing"):
                run_id, restarted = new_run(world, proc)
                events = await restarted.done
                asked = interrupts(events)
                if not asked:
                    return End(run_id=run_id, outcome=outcome_of(events), read="restarted")
                await proc.desk.record(asked, RECORDING)
                await answer(world, proc, of_events(asked), sweep)
            case _:
                raise AssertionError(f"the second process could not resume {run_id}: {ready}")
    raise AssertionError(f"run {run_id} did not end")


def expire(world: Setting, run_id: str) -> None:
    """Move the clock to the expiry of the run's lease, if it holds one."""
    record = read_record(world.db, run_id)
    if record is not None and record.lease is not None:
        world.clock.set(max(world.clock.now(), record.lease.expires_at))


def stopped_at(proc: Proc, label: str) -> str:
    """Return where a process stopped, for assertion messages."""
    last: Boundary | None = proc.process.boundaries[-1] if proc.process.boundaries else None
    return f"{label} ({None if last is None else last.side} {None if last is None else last.port})"


def model_saw(world: Setting, text: str) -> bool:
    """Whether a model request's messages, as compact JSON, hold `text`."""
    return any(
        text
        in json.dumps(
            [message_to_json(message) for message in request.messages], separators=(",", ":")
        )
        for request in world.world.requests
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class First:
    """The first process of a scenario: the run, and whether it halted."""

    proc: Proc
    run_id: str
    run: Consumed
    halted: bool


async def first_process(world: Setting, stop: Stop | None = None) -> First:
    """Run the first process of the plain or interrupting scenario: the run, and its recording."""
    proc = process_in(world, stop)
    run_id, run = new_run(world, proc)
    halted = await until_end_or_halt(run, proc.process)
    if not halted and world.publish_needs_approval:
        recorded = asyncio.ensure_future(proc.desk.record(interrupts(run.events), RECORDING))
        world.tasks.append(recorded)
        late = await first_of(recorded, proc.process)
        return First(proc=proc, run_id=run_id, run=run, halted=late)
    return First(proc=proc, run_id=run_id, run=run, halted=halted)


@dataclass(frozen=True, slots=True, kw_only=True)
class Reference:
    """The boundaries of an uncrashed first process, and the uncrashed usage."""

    boundaries: list[Boundary]
    input_tokens: int
    output_tokens: int


async def uncrashed(publish_needs_approval: bool) -> Reference:
    """Run the scenario without a crash."""
    world = Setting(publish_needs_approval=publish_needs_approval)
    first = await first_process(world)
    assert not first.halted
    end = await recover(world, process_in(world), first.run_id, "approved")
    assert end.outcome == UNCRASHED, end
    usage = summed_usage(world.executions)
    await world.close()
    return Reference(
        boundaries=first.proc.process.boundaries,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
    )


COMMANDS = [
    "call-model",
    "consult",
    "run-tools",
    "load-conversation",
    "append-conversation",
    "save",
]
"""Every command type the plain scenario issues but `emit` (FR-KP1)."""


class KillPointsTest(OfflineAsyncTestCase):
    """kill points (outer checks)"""

    def expect_kill_points(
        self, boundaries: Sequence[Boundary], points: Sequence[str], commands: Sequence[str] = ()
    ) -> None:
        """Check that the boundaries hold each command, and both sides of each port in `points`."""
        issued = {boundary.command for boundary in boundaries}
        for command in commands:
            self.assertIn(command, issued)
        for port in points:
            for side in ["before", "after"]:
                self.assertTrue(
                    any(b.port == port and b.side == side for b in boundaries), f"{side} {port}"
                )

    async def test_kill_points(self) -> None:
        """FR-KP1: given the scenario with the harness and a desk with runs; N the number of
        boundaries of the uncrashed run, when for each n from 1 to N, killAt(n) kills the first
        process, the clock passes expiresAt, and a second process acts on desk.resumeOptions as
        ADR 0008, section 11, says, answering any unknown-outcome request approved (one sweep) or
        denied (another), then every command type the scenario issues but emit, and the before and
        after boundaries of every save and of publish's execute, are among the kill points; for
        every n: at most one effect per key; publish.execute at most once, or twice only after an
        approved unknown-outcome request; one exchange for the run; the outcome equals the
        uncrashed outcome, read from the recovered run's terminal event, from RunEnd when
        resumeOptions answered ended (nothing runs then), or from the restarted run when it
        answered missing (no effect had happened); with a denied unknown outcome the run still ends
        end after a model request holding tool_outcome_unknown; the usage summed over all
        executions' usage events is at least the uncrashed run's and estimated exactly when a model
        call was lost; the record ends ended; denyNetwork records 0 attempts
        """
        reference = await uncrashed(False)
        saves = [
            f"save:{point}" for point in ["created", "model", "reply", "begin", "settle", "end"]
        ]
        self.expect_kill_points(reference.boundaries, [*saves, "execute:publish"], COMMANDS)
        n_max = len(reference.boundaries)

        sweeps: list[Sweep] = ["approved", "denied"]
        for sweep in sweeps:
            for n in range(1, n_max + 1):
                world = Setting()
                first = await first_process(world, Stop(kind="kill", at=n))
                self.assertTrue(first.halted, f"n = {n}")
                before = read_record(world.db, first.run_id)
                effects_at_kill = len(world.world.published) + len(world.world.sent)
                expire(world, first.run_id)
                second = process_in(world)
                end = await recover(world, second, first.run_id, sweep)
                at = stopped_at(first.proc, f"{sweep}, n = {n}")

                self.assertEqual(end.outcome, UNCRASHED, at)
                if end.read == "restarted":
                    self.assertIsNone(before, at)
                    self.assertEqual(effects_at_kill, 0, at)
                if end.read == "ended":
                    self.assertEqual(len(world.executions), 1, at)
                self.assertEqual(list(world.world.effects), [f"{end.run_id}:1:2"], at)
                published = world.world.published
                self.assertLessEqual(len(published), 1 + world.unknown["approved"], at)
                self.assertEqual(len(set(published)), min(1, len(published)), at)
                self.assertEqual(exchanges_of(world.db), [end.run_id], at)
                if world.unknown["denied"] > 0:
                    self.assertTrue(model_saw(world, "tool_outcome_unknown"), at)
                usage = summed_usage(world.executions)
                self.assertGreaterEqual(usage.input_tokens, reference.input_tokens, at)
                self.assertGreaterEqual(usage.output_tokens, reference.output_tokens, at)
                lost = (
                    before is not None
                    and before.status == "running"
                    and before.state.saved == "model"
                )
                self.assertEqual(usage.estimated, lost, at)
                record = read_record(world.db, end.run_id)
                self.assertEqual(None if record is None else record.status, "ended", at)
                await world.close()

    async def test_interrupting_variant(self) -> None:
        """FR-KP4: given the interrupting variant (publish needs approval) with the harness, when
        for each kill point of the first process, before and after the interrupt save and before
        and after the recording, the second process acts on resumeOptions, then when the interrupt
        was saved but not recorded, resumeOptions answers unrecorded with the run's requests; once
        recorded and answered approved, the run ends with the uncrashed outcome and
        publish.execute ran once. No request was resumed as denied without a human answer
        """
        reference = await uncrashed(True)
        self.expect_kill_points(reference.boundaries, ["save:interrupt", "approvals.put"])
        n_max = len(reference.boundaries)

        for n in range(1, n_max + 1):
            world = Setting(publish_needs_approval=True)
            first = await first_process(world, Stop(kind="kill", at=n))
            at = stopped_at(first.proc, f"n = {n}")
            self.assertTrue(first.halted, at)
            before = read_record(world.db, first.run_id)
            recorded = first.run_id in recorded_runs(world.db)
            expire(world, first.run_id)
            second = process_in(world)
            if before is not None and before.status == "interrupted" and not recorded:
                read = await second.desk.resume_options(first.run_id, agent=AGENT)
                assert isinstance(read, ResumeUnrecorded), (at, read)
                self.assertEqual(
                    [event.request.request_id for event in read.requests],
                    [request.request_id for request in before.state.approvals],
                    at,
                )
            end = await recover(world, second, first.run_id, "approved")
            self.assertEqual(end.outcome, UNCRASHED, at)
            self.assertEqual(len(world.world.published), 1, at)
            self.assertFalse(model_saw(world, '"code":"denied"'), at)
            self.assertEqual(len(exchanges_of(world.db)), 1, at)
            await world.close()

    async def test_pause_points(self) -> None:
        """FR-KP5: given the scenario with the harness, when for each boundary n, pauseAt(n) pauses
        the first process (that call and every later port call of it); the clock passes the
        expiresAt of its last applied save; the second process acts on desk.resumeOptions as in
        FR-KP1, answering unknown-outcome requests approved (one sweep) or denied (another), and
        runs to its end; then the first process wakes, then paused before its created save was
        applied: two independent runs, at most one effect per key and one exchange per runId.
        Paused after its end save was applied: the woken process ends with the same outcome and
        saves nothing. Otherwise: the woken process ends with run.error lease_lost and saves
        nothing more; the fake service holds at most one effect per key; publish.execute ran at
        most once without an approved unknown-outcome request; the conversation holds one
        exchange; the record holds the second process's RunEnd
        """
        n_max = len((await uncrashed(False)).boundaries)

        sweeps: list[Sweep] = ["approved", "denied"]
        for sweep in sweeps:
            for n in range(1, n_max + 1):
                world = Setting()
                first = await first_process(world, Stop(kind="pause", at=n))
                at = stopped_at(first.proc, f"{sweep}, n = {n}")
                self.assertTrue(first.halted, at)
                before = read_record(world.db, first.run_id)
                expire(world, first.run_id)
                second = process_in(world)
                end = await recover(world, second, first.run_id, sweep)
                self.assertEqual(end.outcome, UNCRASHED, at)
                settled = world.db.runs.get(end.run_id)

                def saves(proc: Proc = first.proc) -> int:
                    return sum(
                        1
                        for boundary in proc.process.boundaries
                        if boundary.command == "save" and boundary.side == "before"
                    )

                saves_before_waking = saves()
                first.proc.process.wake()
                woken = outcome_of(await first.run.done)
                exchanges = exchanges_of(world.db)

                if before is None:
                    self.assertEqual(end.read, "restarted", at)
                    self.assertEqual(woken, UNCRASHED, at)
                    self.assertEqual(
                        sorted(world.world.effects),
                        sorted([f"{first.run_id}:1:2", f"{end.run_id}:1:2"]),
                        at,
                    )
                    published = world.world.published
                    self.assertEqual(len(set(published)), len(published), at)
                    self.assertEqual(sorted(exchanges), sorted([first.run_id, end.run_id]), at)
                elif before.status == "ended":
                    self.assertEqual(end.read, "ended", at)
                    self.assertEqual(woken, UNCRASHED, at)
                    self.assertEqual(world.db.runs.get(end.run_id), settled, at)
                    self.assertEqual(saves(), saves_before_waking, at)
                else:
                    assert isinstance(woken, ErrorEnd), (at, woken)
                    self.assertEqual(woken.error.code, "lease_lost", at)
                    self.assertEqual(world.db.runs.get(end.run_id), settled, at)
                    self.assertEqual(list(world.world.effects), [f"{end.run_id}:1:2"], at)
                    self.assertLessEqual(
                        len(world.world.published), 1 + world.unknown["approved"], at
                    )
                    self.assertEqual(exchanges, [end.run_id], at)
                    record = read_record(world.db, end.run_id)
                    self.assertEqual(None if record is None else record.end, UNCRASHED, at)
                await world.close()

    async def test_resumed_variant(self) -> None:
        """FR-LS1: given the resumed variant: publish needs approval; the run interrupts, is
        answered approved and resumed through a desk with runs; the harness, when for each kill
        point n of the resumed execution, the first process is killed; a second process calls
        desk.resumeOptions with the clock before expiresAt, then at expiresAt, and acts on the
        answer, then when the end save had been applied, both answers are ended, with the
        uncrashed outcome, and nothing runs. Otherwise the answer before expiresAt is { ready:
        false, reason: 'claimed' }; at expiresAt it is ready, with a lease whose owner is a new
        IdGen id and whose version is one more; the run ends with the uncrashed outcome,
        publish.execute having run at most once per approval; a further resumeOptions gives ended
        """

        async def approved_run() -> tuple[Setting, str]:
            """Return the run interrupted for publish's approval, recorded and answered."""
            world = Setting(publish_needs_approval=True)
            first = await first_process(world)
            assert not first.halted
            helper = process_in(world)
            read = await helper.desk.resume_options(first.run_id, agent=AGENT)
            pending = of_records(read.pending) if isinstance(read, ResumePending) else []
            await answer(world, helper, pending, "approved")
            return world, first.run_id

        async def resume_in(
            world: Setting, run_id: str, stop: Stop | None = None
        ) -> tuple[Proc, Consumed, int]:
            """Resume it in a new process; the offset counts the boundaries of resume_options."""
            proc = process_in(world, stop)
            ready = await proc.desk.resume_options(run_id, agent=AGENT)
            assert isinstance(ready, ResumeReady), f"the approved run {run_id} is not ready"
            offset = len(proc.process.boundaries)
            return proc, resumed(world, proc, ready), offset

        reference, reference_id = await approved_run()
        proc, run, offset = await resume_in(reference, reference_id)
        self.assertEqual(outcome_of(await run.done), UNCRASHED)
        n_max = len(proc.process.boundaries) - offset
        await reference.close()

        for n in range(1, n_max + 1):
            world, run_id = await approved_run()
            proc, execution, _ = await resume_in(world, run_id, Stop(kind="kill", at=offset + n))
            at = stopped_at(proc, f"n = {n}")
            self.assertTrue(await until_end_or_halt(execution, proc.process), at)
            before = read_record(world.db, run_id)
            assert before is not None, at
            second = process_in(world)
            if before.status == "ended":
                executions = len(world.executions)
                world.clock.set(world.clock.now() + LEASE_MS - 1)
                ended = ResumeEnded(end=UNCRASHED)
                self.assertEqual(await second.desk.resume_options(run_id, agent=AGENT), ended, at)
                world.clock.set(world.clock.now() + LEASE_MS)
                self.assertEqual(await second.desk.resume_options(run_id, agent=AGENT), ended, at)
                self.assertEqual(len(world.world.published), 1, at)
                self.assertEqual(len(world.executions), executions, at)
                await world.close()
                continue
            assert before.lease is not None, at
            expires_at = before.lease.expires_at
            world.clock.set(expires_at - 1)
            self.assertEqual(
                await second.desk.resume_options(run_id, agent=AGENT),
                ResumeUnavailable(reason="claimed"),
                at,
            )
            world.clock.set(expires_at)
            taken = await second.desk.resume_options(run_id, agent=AGENT)
            assert isinstance(taken, ResumeReady), (at, taken)
            record = read_record(world.db, run_id)
            assert record is not None and record.lease is not None
            self.assertRegex(record.lease.owner, rf"^p{second.number}-lease-\d+$", at)
            self.assertEqual(record.version, before.version + 1, at)
            events = await resumed(world, second, taken).done
            asked = interrupts(events)
            outcome = outcome_of(events)
            if asked:
                await second.desk.record(asked, RECORDING)
                await answer(world, second, of_events(asked), "approved")
                outcome = (await recover(world, second, run_id, "approved")).outcome
            self.assertEqual(outcome, UNCRASHED, at)
            self.assertLessEqual(len(world.world.published), 1 + world.unknown["approved"], at)
            self.assertIsInstance(
                await second.desk.resume_options(run_id, agent=AGENT), ResumeEnded, at
            )
            await world.close()
