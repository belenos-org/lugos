# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/durable-runs.test.ts
"""Durable runs through the desk: FR-RS2, FR-LS4, FR-DU1, FR-DU2, FR-DU6 and FR-DU7.

ADR 0008, sections 1, 3, 4 and 8, through real agent runs over memory_run_store.
"""

from collections.abc import Sequence
from dataclasses import replace
from typing import Literal

from lugos.core import (
    AgentEvent,
    ApprovalRecord,
    ApprovalStore,
    ApprovalUpdate,
    ApprovalWrite,
    Approved,
    JournalEntry,
    Lease,
    LugosConfigError,
    RunClaim,
    RunRecord,
    RunStore,
    RunWrite,
    SaveEntry,
    SavePort,
    SaveState,
    SerializedRunState,
    StopEnd,
    StoredRun,
    run_record_to_json,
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
    Unfinished,
    create_approvals,
    memory_approval_store,
    memory_run_store,
    run_status,
)
from lugos.testing import OfflineAsyncTestCase, run_store_contract, sequential_ids

from ..support.durable import AGENT, INPUT, Dying, consume, scenario, until_halted
from ..support.runs import (
    MovableClock,
    collect,
    interrupts,
    run_id_of,
    scripted_agent,
    stop_reason_of,
    text_turn,
)

DAY = 86_400_000
LEASE_MS = 1_000
RECORDING = RecordOptions(assignees=["editor"], ttl_ms=DAY)
APPROVED = AnswerInput(actor="editor", answer=Approved())


class RecordingStore:
    """An approval store that records the name of each method called."""

    def __init__(self, inner: ApprovalStore, calls: list[str]) -> None:
        """Wrap `inner`."""
        self._inner = inner
        self.calls = calls

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Record, then delegate."""
        self.calls.append("save_run")
        await self._inner.save_run(run_id, state)

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Record, then delegate."""
        self.calls.append("load_run")
        return await self._inner.load_run(run_id)

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Record, then delegate."""
        self.calls.append("claim_run")
        return await self._inner.claim_run(run_id, version)

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Record, then delegate."""
        self.calls.append("put")
        return await self._inner.put(record)

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Record, then delegate."""
        self.calls.append("get")
        return await self._inner.get(request_id)

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Record, then delegate."""
        self.calls.append("answer")
        return await self._inner.answer(request_id, version, update)

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """Record, then delegate."""
        self.calls.append("pending_for")
        return await self._inner.pending_for(assignee)

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """Record, then delegate."""
        self.calls.append("for_run")
        return await self._inner.for_run(run_id)


class CountingRuns:
    """A run store that counts its writes and the leases of the records it creates."""

    def __init__(self) -> None:
        """Wrap a memory run store."""
        self._inner = memory_run_store()
        self.writes = 0
        self.created: list[Lease | None] = []

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Note the lease, then delegate."""
        self.created.append(record.lease)
        return await self._inner.create(record)

    async def load(self, run_id: str) -> RunRecord | None:
        """Delegate."""
        return await self._inner.load(run_id)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Delegate."""
        return await self._inner.acquire(run_id, version, lease, now)

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Count, then delegate."""
        self.writes += 1
        return await self._inner.write(run_id, owner, version, update)


class Durable:
    """A desk with runs over memory stores, a movable clock at 1,000 and lease ids `lease-N`."""

    def __init__(
        self, approvals: ApprovalStore | None = None, runs: RunStore | None = None
    ) -> None:
        """Build the desk."""
        self.clock = MovableClock(1_000)
        self.approvals: ApprovalStore = approvals or memory_approval_store()
        self.runs: RunStore = runs or memory_run_store()
        self.desk: ApprovalDesk = create_approvals(
            store=self.approvals,
            clock=self.clock,
            runs=DurableRuns(store=self.runs, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )


def run_id_in(events: Sequence[AgentEvent]) -> str:
    """Return the run id of a run's events."""
    return run_id_of(events) or ""


async def json_of(runs: RunStore, run_id: str) -> object:
    """Return a run's record as JSON, or None."""
    record = await runs.load(run_id)
    return None if record is None else run_record_to_json(record)


class MemoryRunStoreTest(OfflineAsyncTestCase):
    """memoryRunStore."""

    async def test_contract(self) -> None:
        """FR-RS2: given memoryRunStore() from @lugos/hitl, and the harness's JSON run store, when
        runStoreContract runs against each, then every case passes
        """
        # The harness's JSON run store is a double of the reference's kill-point harness, which
        # this port does not carry: the contract runs against memory_run_store alone.
        cases = run_store_contract(memory_run_store)
        self.assertGreater(len(cases), 0)
        for case in cases:
            with self.subTest(case.name):
                await case.run()


class DeskWithRunsTest(OfflineAsyncTestCase):
    """the desk with runs."""

    async def test_leases(self) -> None:
        """FR-LS4: given a desk with runs: { store: memoryRunStore(), ids, leaseMs: 1000 } and a
        stored run whose lease expires at T; a durableRun() port reused for a second run, one used
        to resume, and a resume port used for a new run, when resumeOptions is called at T − 1 and
        at T; the old owner then saves through its port; release with the acquired version, then
        with a stale one; each misused port saves, then at T − 1 it gives claimed; at T it is
        ready, with expiresAt T + 1,000, version one more and the next IdGen id as owner; the old
        owner's save answers lost; the first release removes the lease and the second changes
        nothing. Each misused port answers lost to its first unfitting save and throws nothing;
        the store is unchanged
        """  # noqa: RUF002 (the reference title's minus sign, verbatim)
        # The store counts its writes: a fencing store refuses a stale write anyway, so only the
        # count shows that a stale release does not try one.
        counting = CountingRuns()
        world = Durable(runs=counting)
        clock, runs, desk = world.clock, world.runs, world.desk
        t = clock.now() + LEASE_MS
        events = await collect(scenario(clock, True).run(INPUT))
        asked = interrupts(events)[0]
        # A run with nothing left to answer, so that a lease alone decides.
        state = replace(asked.state, approvals=())
        run_id = state.run_id
        old = desk.durable_run()
        self.assertEqual(await old.save(SaveState(point="created", state=state)), "ok")
        stored = await runs.load(run_id)
        assert stored is not None
        self.assertEqual(stored.lease, Lease(owner="lease-1", expires_at=t))

        clock.set(t - 1)
        self.assertEqual(await desk.resume_options(run_id), ResumeUnavailable(reason="claimed"))
        clock.set(t)
        ready = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady)
        self.assertEqual(ready.version, stored.version + 1)
        loaded = await runs.load(run_id)
        assert loaded is not None
        self.assertEqual(loaded.lease, Lease(owner="lease-2", expires_at=t + LEASE_MS))
        self.assertEqual(await old.save(SaveState(point="model", state=state)), "lost")

        await desk.release(run_id, ready.version)
        released = await runs.load(run_id)
        assert released is not None
        self.assertIsNone(released.lease)
        await desk.release(run_id, ready.version - 1)
        self.assertEqual(await runs.load(run_id), released)
        # A stale release while a newer lease is live changes nothing either.
        newer = await desk.resume_options(run_id)
        assert isinstance(newer, ResumeReady)
        self.assertEqual(newer.version, ready.version + 1)
        live = await runs.load(run_id)
        assert live is not None
        self.assertEqual(live.lease, Lease(owner="lease-3", expires_at=t + LEASE_MS))
        writes_before = counting.writes
        await desk.release(run_id, ready.version)
        self.assertEqual(await runs.load(run_id), live)
        self.assertEqual(counting.writes, writes_before)

        before = await json_of(runs, run_id)
        other = replace(state, run_id="run-other")
        third = replace(state, run_id="run-third")
        reused = desk.durable_run()
        self.assertEqual(await reused.save(SaveState(point="created", state=other)), "ok")
        reused_record = await json_of(runs, "run-other")
        assert ready.durable is not None
        misuses: list[tuple[SavePort, SaveState | SaveEntry]] = [
            (reused, SaveState(point="created", state=third)),
            (desk.durable_run(), SaveState(point="model", state=third)),
            (desk.durable_run(), SaveEntry(point="begin", entry=JournalEntry(key="run-third:1:0"))),
            (ready.durable, SaveState(point="created", state=third)),
        ]
        for port, save in misuses:
            self.assertEqual(await port.save(save), "lost", save.point)
        self.assertEqual(await json_of(runs, run_id), before)
        self.assertEqual(await json_of(runs, "run-other"), reused_record)
        self.assertIsNone(await runs.load("run-third"))

    async def test_judge_findings(self) -> None:
        """Regression: M5 judge findings (52eb82d): keeps two ADR 0008 rules for direct desk users:
        a run of another agent reads as missing before any claim, and a save port whose created
        save meets an existing record answers lost
        """
        world = Durable()
        clock, runs, desk = world.clock, world.runs, world.desk
        events = await collect(scenario(clock, True).run(INPUT, durable=desk.durable_run()))
        run_id = run_id_in(events)
        asked = interrupts(events)
        await desk.record(asked, RECORDING)
        await desk.answer(asked[0].request.request_id, APPROVED)
        before = await json_of(runs, run_id)

        self.assertEqual(
            await desk.resume_options(run_id, agent="another-agent"),
            ResumeUnavailable(reason="missing"),
        )
        self.assertEqual(await json_of(runs, run_id), before)

        state = asked[0].state
        created = SaveState(point="created", state=state)
        self.assertEqual(await desk.durable_run().save(created), "lost")
        self.assertEqual(await json_of(runs, run_id), before)
        self.assertIsInstance(await desk.resume_options(run_id, agent=AGENT), ResumeReady)

    async def test_run_store(self) -> None:
        """FR-DU1: given an approval store double that records its calls; a desk with runs; a
        scenario run started with durable: desk.durableRun() and interrupted for publish's
        approval, when the interrupt is recorded, runAgent and resumeOptions are called before
        and after the answer, then the run store holds a record created with a lease from the
        desk's ids and clock; the approval store receives put and get but no saveRun, loadRun or
        claimRun; runAgent gives the agent's name from the record; before the answer
        resumeOptions lists the pending request; after it, it is ready with the answers and a
        durable port whose journal is the record's
        """
        calls: list[str] = []
        counting = CountingRuns()
        world = Durable(approvals=RecordingStore(memory_approval_store(), calls), runs=counting)
        clock, desk = world.clock, world.desk
        events = await collect(scenario(clock, True).run(INPUT, durable=desk.durable_run()))
        run_id = run_id_in(events)
        self.assertEqual(
            counting.created, [Lease(owner="lease-1", expires_at=clock.now() + LEASE_MS)]
        )
        loaded = await counting.load(run_id)
        self.assertEqual(None if loaded is None else loaded.status, "interrupted")

        asked = interrupts(events)
        self.assertEqual(len(asked), 1)
        await desk.record(asked, RECORDING)
        self.assertEqual(await desk.run_agent(run_id), AGENT)
        request_id = asked[0].request.request_id
        pending = await desk.resume_options(run_id)
        assert isinstance(pending, ResumePending)
        self.assertEqual(
            [(record.request_id, record.status) for record in pending.pending],
            [(request_id, "pending")],
        )
        await desk.answer(request_id, APPROVED)
        self.assertEqual(await desk.run_agent(run_id), AGENT)
        ready = await desk.resume_options(run_id)
        record = await counting.load(run_id)
        assert isinstance(ready, ResumeReady) and record is not None
        self.assertEqual(ready.resume, asked[0].state)
        self.assertEqual(ready.approvals, {request_id: Approved()})
        self.assertEqual(ready.version, record.version)
        assert ready.durable is not None
        self.assertEqual(tuple(ready.durable.journal), record.journal)
        self.assertIn("put", calls)
        self.assertIn("get", calls)
        for method in ("save_run", "load_run", "claim_run"):
            self.assertNotIn(method, calls)

    async def test_unknown_outcome(self) -> None:
        """FR-DU2: given a desk with runs; a recovered run interrupted with an unknown-outcome
        request, recorded with asker: 'alice' and assign giving ['editor'], when it is recorded and
        answered approved with an input, then approved, then the record holds outcomeUnknown with
        the key and assignees: ['editor']; the answer with input returns { kind: 'invalid' } and
        the record stays pending; the plain approval is stored approved
        """
        world = Durable()
        clock, desk = world.clock, world.desk
        killed = Dying(
            desk.durable_run(),
            lambda save: (
                isinstance(save, SaveEntry)
                and save.point == "begin"
                and save.entry.key.endswith(":1:1")
            ),
        )
        await until_halted(killed, consume(scenario(clock, False).run(INPUT, durable=killed)))
        clock.set(clock.now() + LEASE_MS)
        ready = await desk.resume_options("run-1")
        assert isinstance(ready, ResumeReady)
        recovered = await collect(
            scenario(clock, False, "rec-").run(
                resume=ready.resume, approvals=ready.approvals, durable=ready.durable
            )
        )
        asked = interrupts(recovered)
        self.assertEqual(len(asked), 1)
        request = asked[0].request
        self.assertEqual(
            None if request.outcome_unknown is None else request.outcome_unknown.key, "run-1:1:1"
        )
        await desk.record(asked, replace(RECORDING, asker="alice"))
        record = await desk.get(request.request_id)
        assert record is not None and record.outcome_unknown is not None
        self.assertEqual(
            (record.outcome_unknown.key, record.assignees, record.status),
            ("run-1:1:1", ("editor",), "pending"),
        )
        edited = AnswerInput(actor="editor", answer=Approved(input={"id": "x"}))
        outcome = await desk.answer(request.request_id, edited)
        self.assertEqual(outcome.kind, "invalid")
        self.assertIsNone(outcome.record)
        again = await desk.get(request.request_id)
        self.assertEqual(None if again is None else again.status, "pending")
        approved = await desk.answer(request.request_id, APPROVED)
        assert approved.record is not None and approved.record.outcome_unknown is not None
        self.assertEqual(
            (approved.kind, approved.record.status, approved.record.outcome_unknown.key),
            ("ok", "approved", "run-1:1:1"),
        )

    async def test_readiness(self) -> None:
        """FR-DU6: given a desk with runs: an interrupted record whose requests have no approval
        record; an ended record with RunEnd { stopReason: 'end', output }; an interrupted run
        acquired by resumeOptions, then released; a recovered run acquired, then released, when
        resumeOptions reads the first two; release is called on the last two, then the first gives
        { ready: false, reason: 'unrecorded', requests }, the run's interrupt events rebuilt from
        the record, and resumes nothing as denied; after record with them, resumeOptions lists them
        as pending. The second gives { ready: false, reason: 'ended', end } with that output. The
        released interrupted run reads interrupted again; the released recovered run keeps running
        and reads stranded
        """
        world = Durable()
        clock, runs, desk = world.clock, world.runs, world.desk
        events = await collect(scenario(clock, True).run(INPUT, durable=desk.durable_run()))
        run_id = run_id_in(events)
        unrecorded = await desk.resume_options(run_id)
        self.assertEqual(unrecorded, ResumeUnrecorded(requests=tuple(interrupts(events))))
        assert isinstance(unrecorded, ResumeUnrecorded)
        await desk.record(unrecorded.requests, RECORDING)
        request_id = interrupts(events)[0].request.request_id
        pending = await desk.resume_options(run_id)
        assert isinstance(pending, ResumePending)
        self.assertEqual(
            [(record.request_id, record.status) for record in pending.pending],
            [(request_id, "pending")],
        )

        plain = scripted_agent([], [text_turn("Done.")], "plain-")
        ended = await collect(plain.run("Hello.", durable=desk.durable_run()))
        self.assertEqual(stop_reason_of(ended), "end")
        self.assertEqual(
            await desk.resume_options(run_id_in(ended)),
            ResumeEnded(end=StopEnd(stop_reason="end", output="Done.")),
        )

        await desk.answer(request_id, APPROVED)
        acquired = await desk.resume_options(run_id)
        assert isinstance(acquired, ResumeReady)
        await desk.release(run_id, acquired.version)
        released = await runs.load(run_id)
        assert released is not None
        self.assertEqual(run_status(released, clock.now()), Unfinished(kind="interrupted"))

        killed = Dying(desk.durable_run(), lambda save: save.point == "reply")
        await until_halted(
            killed, consume(scenario(clock, False, "kill-").run(INPUT, durable=killed))
        )
        clock.set(clock.now() + LEASE_MS)
        recovered = await desk.resume_options("kill-1")
        assert isinstance(recovered, ResumeReady)
        await desk.release("kill-1", recovered.version)
        stranded = await runs.load("kill-1")
        assert stranded is not None
        self.assertEqual(stranded.status, "running")
        self.assertEqual(run_status(stranded, clock.now()), Unfinished(kind="stranded"))

    async def test_record_needs_a_run_record(self) -> None:
        """FR-DU7: given a desk with runs; the interrupt events of a run started without durable;
        the recorded events of a durable run, recorded again after that run was resumed and ended,
        when record is called with each, then the first throws LugosConfigError and writes no
        approval record. The late recording throws nothing and changes no record (put gives
        conflict)
        """
        world = Durable()
        clock, approvals, desk = world.clock, world.approvals, world.desk
        loose = await collect(scenario(clock, True, "loose-").run(INPUT))
        loose_asked = interrupts(loose)
        self.assertEqual(len(loose_asked), 1)
        with self.assertRaises(LugosConfigError):
            await desk.record(loose_asked, RECORDING)
        self.assertEqual(list(await approvals.for_run("loose-1")), [])

        events = await collect(scenario(clock, True).run(INPUT, durable=desk.durable_run()))
        asked = interrupts(events)
        await desk.record(asked, RECORDING)
        await desk.answer(asked[0].request.request_id, APPROVED)
        ready = await desk.resume_options(run_id_in(events))
        assert isinstance(ready, ResumeReady)
        resumed = await collect(
            scenario(clock, True, "again-").run(
                resume=ready.resume, approvals=ready.approvals, durable=ready.durable
            )
        )
        self.assertEqual(stop_reason_of(resumed), "end")
        before = list(await approvals.for_run(run_id_in(events)))
        writes = await desk.record(asked, RECORDING)
        self.assertEqual([write.kind for write in writes], ["conflict"])
        self.assertEqual(list(await approvals.for_run(run_id_in(events))), before)
