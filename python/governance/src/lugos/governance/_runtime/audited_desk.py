# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The audited desk (ADR 0017, section 6).

Every recorded request, every answer (refused ones included), every claim, refusal and release
gives an entry. `get`, `queue`, `run_agent` and `durable_run` pass through.
"""

from collections.abc import Sequence

from lugos.core import AgentEvent, ApprovalRecord, ApprovalWrite, Denied, SavePort
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    ApprovalDesk,
    RecordOptions,
    ResumeEnded,
    ResumePending,
    ResumeReadiness,
    ResumeReady,
    ResumeUnrecorded,
)

from .._domain.audit import AuditFields, reason_of, record_ids
from .audit import AuditOptions, send


class AuditedDesk(ApprovalDesk):
    """An approval desk whose operations give audit entries; use `audited_desk`.

    It goes wherever its desk goes, and a durable desk stays durable.
    """

    def __init__(self, desk: ApprovalDesk, options: AuditOptions) -> None:
        self._desk = desk
        self._options = options
        self._content = options.content == "entry"

    def durable_run(self) -> SavePort:
        """Return the desk's save port for one new durable run."""
        return self._desk.durable_run()

    async def record(
        self, events: AgentEvent | Sequence[AgentEvent], options: RecordOptions
    ) -> tuple[ApprovalWrite, ...]:
        """Record the requests, then give an `approval.requested` entry each, the asker as actor."""
        writes = await self._desk.record(events, options)
        for write in writes:
            record = write.record
            fields: AuditFields = {"type": "approval.requested", **record_ids(record)}
            if options.asker is not None:
                fields["actor"] = options.asker
            fields["outcome"] = write.kind
            await send(self._options, {**fields, **reason_of(self._content, record.request_reason)})
        return writes

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record as read now, as the desk does."""
        return await self._desk.get(request_id)

    async def answer(self, request_id: str, input: AnswerInput) -> AnswerOutcome:
        """Answer, then give an `approval.answered` entry with the answering actor."""
        answered = await self._desk.answer(request_id, input)
        record = answered.record
        written = record if answered.kind == "ok" else None
        ids = record_ids(record) if record is not None else None
        fields: AuditFields = {"type": "approval.answered", **(ids or {"request_id": request_id})}
        fields["actor"] = input.actor
        fields["outcome"] = answered.kind if written is None else written.status
        if written is not None and written.action not in (None, "accept"):
            fields["code"] = written.action
        denial = input.answer.reason if isinstance(input.answer, Denied) else None
        await send(self._options, {**fields, **reason_of(self._content, denial)})
        return answered

    async def resume_options(self, run_id: str, *, agent: str | None = None) -> ResumeReadiness:
        """Claim the run as the desk does, then give `run.claimed` or `resume.refused`.

        When the sink refuses `run.claimed`, the claim is released and `audit_failed` raised.
        """
        readiness = await self._desk.resume_options(run_id, agent=agent)
        if not isinstance(readiness, ResumeReady):
            code = (
                "pending"
                if isinstance(readiness, ResumePending)
                else "unrecorded"
                if isinstance(readiness, ResumeUnrecorded)
                else "ended"
                if isinstance(readiness, ResumeEnded)
                else readiness.reason
            )
            await send(self._options, {"type": "resume.refused", "run_id": run_id, "code": code})
            return readiness
        try:
            await send(self._options, {"type": "run.claimed", "run_id": run_id})
        except BaseException:
            await self._desk.release(run_id, readiness.version)
            raise
        return readiness

    async def release(self, run_id: str, version: int) -> None:
        """Release the claim as the desk does, then give a `run.released` entry."""
        await self._desk.release(run_id, version)
        await send(self._options, {"type": "run.released", "run_id": run_id})

    async def run_agent(self, run_id: str) -> str | None:
        """Return the name of the agent that recorded the run, as the desk does."""
        return await self._desk.run_agent(run_id)

    async def queue(self, assignee: str) -> tuple[ApprovalRecord, ...]:
        """Return the assignee's queue, as the desk does."""
        return await self._desk.queue(assignee)


def audited_desk(desk: ApprovalDesk, options: AuditOptions) -> AuditedDesk:
    """Return `desk`, auditing each request it records, answer, claim, refusal and release.

    `approval.requested` has the asker as actor, `approval.answered` the answering actor;
    `resume_options` gives `run.claimed` or `resume.refused`. When the sink refuses `run.claimed`,
    the claim is released and `resume_options` raises `audit_failed`; the other methods raise it
    after their operation took effect.
    """
    return AuditedDesk(desk, options)
