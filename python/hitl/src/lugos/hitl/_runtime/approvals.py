# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Approval requests over an ApprovalStore (ADR 0004, section 4).

The store compares and sets versions, and the desk owns idempotency, expiry and the single resume
of a run. With `runs` (ADR 0008, section 8), run state lives in a RunStore under leases instead.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, TypeAlias

from lugos.core import (
    AgentEvent,
    ApprovalRecord,
    Approvals,
    ApprovalStore,
    ApprovalUpdate,
    ApprovalWrite,
    Clock,
    IdGen,
    Interrupted,
    Lease,
    LugosConfigError,
    RunEnd,
    RunStore,
    RunWrite,
    SavePort,
    SerializedRunState,
)

from .._domain.requests import (
    AnswerInput,
    AnswerOutcome,
    RecordOptions,
    answers_for,
    decide_answer,
    interrupts_of,
    new_records,
    read_at,
    records_for,
    resumable_by,
)
from .save_port import LeasedPort, now_of


@dataclass(frozen=True, slots=True, kw_only=True)
class DurableRuns:
    """Where a desk keeps durable runs: a run store, the lease owners' ids and the lease length.

    `lease_ms` is a positive whole number of milliseconds; `ids` is required.
    """

    store: RunStore
    ids: IdGen | None
    lease_ms: float


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeReady:
    """The run is claimed by this caller at `version`, ready to resume with `approvals`."""

    resume: SerializedRunState
    approvals: Approvals
    version: int
    durable: SavePort | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumePending:
    """Requests of the run are still pending."""

    pending: tuple[ApprovalRecord, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeUnavailable:
    """The run is claimed by another caller, or missing."""

    reason: Literal["claimed", "missing"]


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeUnrecorded:
    """The interrupt events of a durable run whose requests have no approval record yet."""

    requests: tuple[Interrupted, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeEnded:
    """The durable run has ended."""

    end: RunEnd


ResumeReadiness: TypeAlias = (
    ResumeReady | ResumePending | ResumeUnavailable | ResumeUnrecorded | ResumeEnded
)
"""What `resume_options` returns."""


class ApprovalDesk:
    """Records, answers, queues and resumes approval requests. Every time comes from `clock`.

    The store compares and sets versions; the desk owns idempotency, expiry and the single resume
    of a run.
    """

    def __init__(self, store: ApprovalStore, clock: Clock, runs: DurableRuns | None) -> None:
        """Keep the stores and the clock; use `create_approvals`."""
        self._store = store
        self._clock = clock
        self._runs = runs

    def durable_run(self) -> SavePort:
        """Return the save port of a new run, to pass as `durable` to `agent.run`.

        One port per run. Raises `LugosConfigError` on a desk created without `runs`.
        """
        runs = self._durable()
        owner = _next_owner(runs)
        return LeasedPort(runs.store, int(runs.lease_ms), self._clock, owner, 0, ())

    def _durable(self) -> DurableRuns:
        if self._runs is None:
            raise LugosConfigError("durable_run needs a desk created with runs")
        return self._runs

    async def _records_of(
        self, run_id: str, state: SerializedRunState
    ) -> list[ApprovalRecord | None]:
        """Return the request records of a run's requests as read now; see `records_for`."""
        stored = [await self._store.get(request.request_id) for request in state.approvals]
        now = now_of(self._clock)
        read = [None if record is None else read_at(record, now) for record in stored]
        return records_for(run_id, state.approvals, read)

    async def record(
        self, events: AgentEvent | Sequence[AgentEvent], options: RecordOptions
    ) -> tuple[ApprovalWrite, ...]:
        """Store the requests of a run's `interrupt` events, pending, and the run's latest state.

        Return one write per request: `conflict` when its `request_id` was already stored. The
        state is written once, unless the store already holds that same state. A desk with `runs`
        writes request records only, and raises `LugosConfigError` before writing anything when
        the run store holds no record of the run (a run started without `durable`).
        """
        interrupts = interrupts_of(events)
        runs = self._runs
        if runs is not None and interrupts:
            run_id = interrupts[0].state.run_id
            if await runs.store.load(run_id) is None:
                raise LugosConfigError(f"run {run_id} has no run record: run it durable")
        writes = [
            await self._store.put(record)
            for record in new_records(interrupts, options, now_of(self._clock))
        ]
        if interrupts and runs is None:
            state = interrupts[0].state
            stored = await self._store.load_run(state.run_id)
            if stored is None or stored.state != state:
                await self._store.save_run(state.run_id, state)
        return tuple(writes)

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record as read now, so that an overdue pending request reads `expired`."""
        record = await self._store.get(request_id)
        return None if record is None else read_at(record, now_of(self._clock))

    async def answer(self, request_id: str, input: AnswerInput) -> AnswerOutcome:
        """Answer a pending request; repeating the same answer returns the same record.

        An elicitation is answered only by its asker, else `forbidden`, approved with `content` its
        form accepts (stored with `action` `accept`) or denied, possibly with MCP's `action`. Other
        requests take neither `content` nor `action`. An answer that does not fit is `invalid`.
        """
        stored = await self._store.get(request_id)
        if stored is None:
            return AnswerOutcome(kind="missing")
        now = now_of(self._clock)
        decided = decide_answer(read_at(stored, now), input, now)
        if isinstance(decided, AnswerOutcome):
            return decided
        written = await self._store.answer(request_id, stored.version, decided)
        if written is None:
            return AnswerOutcome(kind="missing")
        if written.kind == "ok":
            return AnswerOutcome(kind="ok", record=written.record)
        again = decide_answer(read_at(written.record, now), input, now)
        return (
            AnswerOutcome(kind="conflict", record=written.record)
            if isinstance(again, ApprovalUpdate)
            else again
        )

    async def resume_options(self, run_id: str, *, agent: str | None = None) -> ResumeReadiness:
        """Return the options to resume the run with, once every request of its state is answered.

        With `agent`, a run that another agent recorded reads as `missing` and stays unclaimed.
        `ResumeReady` means this caller claimed the run, at `version`, which `release` takes. On a
        desk with `runs` the run store decides: an ended run gives `ResumeEnded`, a live lease
        `claimed`, requests without an approval record `ResumeUnrecorded` (never denied);
        otherwise the run is acquired under a new lease and `ResumeReady.durable` is its port.
        """
        if self._runs is not None:
            return await self._durable_options(self._runs, run_id, agent)
        run = await self._store.load_run(run_id)
        if run is None or not resumable_by(run.state, agent):
            return ResumeUnavailable(reason="missing")
        if run.claimed:
            return ResumeUnavailable(reason="claimed")
        answers = answers_for(run.state.approvals, await self._records_of(run_id, run.state))
        if isinstance(answers, tuple):
            return ResumePending(pending=answers)
        claim = await self._store.claim_run(run_id, run.version)
        if claim is None or claim.kind != "ok":
            return ResumeUnavailable(reason="claimed")
        return ResumeReady(resume=claim.run.state, approvals=answers, version=claim.run.version)

    async def release(self, run_id: str, version: int) -> None:
        """Give up a claim that `resume_options` took at `version` and whose run could not start.

        When the run is still claimed at that version, its state is saved again, unclaimed. The
        answers stay. On a desk with `runs`, a lease still held at `version` is released: a run
        that had not started again reads `interrupted`, a recovered run reads `stranded`.
        """
        if self._runs is None:
            run = await self._store.load_run(run_id)
            if run is not None and run.claimed and run.version == version:
                await self._store.save_run(run_id, run.state)
            return
        record = await self._runs.store.load(run_id)
        if record is None or record.lease is None or record.version != version:
            return
        # An interrupt state (no `saved`) was never resumed: it reads `interrupted` again.
        status = "interrupted" if record.state.saved is None else None
        release = RunWrite(status=status, expires_at=None)
        await self._runs.store.write(run_id, record.lease.owner, version, release)

    async def run_agent(self, run_id: str) -> str | None:
        """Return the name of the agent whose state the store holds for the run; None for none."""
        if self._runs is not None:
            record = await self._runs.store.load(run_id)
            return None if record is None else record.state.agent
        run = await self._store.load_run(run_id)
        return None if run is None else run.state.agent

    async def _durable_options(
        self, runs: DurableRuns, run_id: str, agent: str | None
    ) -> ResumeReadiness:
        """Read the run from the run store; a ready run is acquired under a new lease."""
        record = await runs.store.load(run_id)
        if record is None or not resumable_by(record.state, agent):
            return ResumeUnavailable(reason="missing")
        if record.status == "ended" and record.end is not None:
            return ResumeEnded(end=record.end)
        now = now_of(self._clock)
        if record.lease is not None and now < record.lease.expires_at:
            return ResumeUnavailable(reason="claimed")
        state = record.state
        records = await self._records_of(run_id, state)
        if None in records:
            rebuilt = tuple(
                Interrupted(request=request, state=state) for request in state.approvals
            )
            return ResumeUnrecorded(requests=rebuilt)
        answers = answers_for(state.approvals, records)
        if isinstance(answers, tuple):
            return ResumePending(pending=answers)
        owner = _next_owner(runs)
        lease = Lease(owner=owner, expires_at=now + int(runs.lease_ms))
        acquired = await runs.store.acquire(run_id, record.version, lease, now)
        if acquired is None or acquired[0] != "ok":
            return ResumeUnavailable(reason="claimed")
        held = acquired[1]
        port = LeasedPort(
            runs.store, int(runs.lease_ms), self._clock, owner, held.version, held.journal, run_id
        )
        return ResumeReady(resume=held.state, approvals=answers, version=held.version, durable=port)

    async def queue(self, assignee: str) -> tuple[ApprovalRecord, ...]:
        """Return the assignee's pending requests, by creation time; expired ones are left out."""
        now = now_of(self._clock)
        pending = await self._store.pending_for(assignee)
        return tuple(record for record in pending if read_at(record, now).status == "pending")


def _next_owner(runs: DurableRuns) -> str:
    if runs.ids is None:
        raise LugosConfigError("runs needs ids")
    return runs.ids.next()


def create_approvals(
    *, store: ApprovalStore, clock: Clock, runs: DurableRuns | None = None
) -> ApprovalDesk:
    """Return an approval desk over `store`, reading every time from `clock`.

    With `runs`, run state lives in the run store under leases: `durable_run` gives a new run's
    save port, and `resume_options` acquires a run whose lease is free. Raises `LugosConfigError`
    when `runs` has no `ids` or a `lease_ms` that is not a positive whole number.
    """
    if runs is not None:
        lease = runs.lease_ms
        whole = math.isfinite(lease) and lease > 0 and float(lease).is_integer()
        if runs.ids is None or not whole:
            raise LugosConfigError(f"runs needs ids and a positive integer lease_ms, not {lease}")
    return ApprovalDesk(store, clock, runs)
