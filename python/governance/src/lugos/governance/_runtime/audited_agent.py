# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The audited agent (ADR 0017, section 6).

It owns the iteration of the inner run, as the traced agent does, and gives the sink an entry for
each auditable event before yielding it. A sink failure is fail-closed: a resume is never pulled,
a run in progress is aborted and drained, and the outer stream ends with `run.error` coded
`audit_failed`.
"""

from collections.abc import AsyncGenerator
from typing import Protocol

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approvals,
    Conversation,
    LugosError,
    ModelPort,
    RunFailed,
    RunHandle,
    RunInput,
    RunStarted,
    SavePort,
    SerializableError,
    SerializedRunState,
)

from .._domain.audit import event_entry, resume_entries
from .audit import AuditOptions, audit_failed, send


class AuditableAgent(Protocol):
    """What `audited_agent` wraps: an `Agent`, a wrapped one, or any object that runs like one."""

    @property
    def name(self) -> str:
        """The agent's name."""
        ...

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
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...


def _refused(error: Exception) -> RunFailed:
    failure = error if isinstance(error, LugosError) else audit_failed(error)
    name = type(failure).__name__
    return RunFailed(error=SerializableError(name=name, message=failure.message, code=failure.code))


class AuditedAgent:
    """An agent whose runs give audit entries; use `audited_agent`."""

    def __init__(self, agent: AuditableAgent, options: AuditOptions) -> None:
        """Keep the inner agent and the options; use `audited_agent`."""
        self._agent = agent
        self._options = options

    @property
    def name(self) -> str:
        """The inner agent's name."""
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
        """Run the inner agent with the same options, auditing its events.

        Closing the iteration early aborts the inner run through a signal of the audited agent's
        own, never the caller's `signal`, and audits the rest of its events.
        """
        own = AbortController()
        inner = self._agent.run(
            input,
            context=context,
            signal=own.signal if signal is None else AbortSignal.any([signal, own.signal]),
            model=model,
            resume=resume,
            approvals=approvals,
            conversation=conversation,
            durable=durable,
        )
        given: Approvals = {} if approvals is None else approvals
        return RunHandle(self._audited(inner, own, resume, given), own.abort)

    async def _audited(
        self,
        inner: RunHandle,
        own: AbortController,
        resume: SerializedRunState | None,
        approvals: Approvals,
    ) -> AsyncGenerator[AgentEvent, None]:
        content = self._options.content == "entry"
        run_id, agent = ("", self._agent.name) if resume is None else (resume.run_id, resume.agent)
        if resume is not None:
            try:
                for fields in resume_entries(resume, approvals, content):
                    await send(self._options, fields)
            except Exception as error:
                yield RunStarted(run_id=run_id, agent=agent)
                yield _refused(error)
                return
        source = aiter(inner)
        async for event in source:
            if isinstance(event, RunStarted):
                run_id, agent = event.run_id, event.agent
            fields = event_entry(event, run_id, agent, content, resume is not None)
            try:
                if fields is not None:
                    await send(self._options, fields)
            except Exception as error:
                # Nothing runs after the refused entry: the inner run saves its end, unyielded.
                own.abort()
                async for _ in source:
                    pass
                yield _refused(error)
                return
            yield event


def audited_agent(agent: AuditableAgent, options: AuditOptions) -> AuditedAgent:
    """Return an agent whose runs give audit entries.

    A resume's `run.started` and `approval.applied` entries are written before its first pull; a
    new run's `run.started` when its event arrives; then `hook.decision`, `approval.raised` and
    `run.ended`. Each entry is accepted before its event is yielded and before the next pull.
    """
    return AuditedAgent(agent, options)
