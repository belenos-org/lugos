# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Online scoring off the hot path (ADR 0014, section 9).

A wrapper like the traced agent: it re-yields every event unchanged and starts the scoring of an
ended run in a task it does not await. No timer, no unhandled exception: every failure goes to
`on_error`, and a full queue drops the run.
"""

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approvals,
    Clock,
    Conversation,
    ModelPort,
    RunFailed,
    RunFinished,
    RunHandle,
    RunInput,
    RunnableAgent,
    RunStarted,
    SavePort,
    SerializedRunState,
    result_from_events,
)

from .._domain.feedback import Feedback, FeedbackLink, feedback_from
from .._domain.score import EvalCase, NotScored, ScoreResult, ScorerInput
from .scorers import Scorer


class ScoredAgent:
    """An agent whose ended runs are scored; `flush()` returns once no scoring is pending."""

    def __init__(
        self,
        agent: RunnableAgent,
        scorers: Sequence[Scorer[EvalCase]],
        sample: Callable[[ScorerInput[EvalCase]], bool],
        sink: Callable[[Sequence[Feedback]], Awaitable[None] | None],
        clock: Clock,
        link: Callable[[str], FeedbackLink] | None,
        max_pending: int,
        on_error: Callable[[BaseException], None] | None,
        on_drop: Callable[[str], None] | None,
    ) -> None:
        """Keep the agent and the options; use `scored_agent`."""
        self._agent = agent
        self._scorers = scorers
        self._sample = sample
        self._sink = sink
        self._clock = clock
        self._link = link
        self._max_pending = max_pending
        self._on_error = on_error
        self._on_drop = on_drop
        self._pending: set[asyncio.Task[None]] = set()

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
        """Run the inner agent with the same options; its events are re-yielded unchanged.

        Closing the iteration early aborts the inner run through a signal of the scored agent's
        own, never the caller's `signal`, and that run is not scored.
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
        stopped: list[bool] = []

        def stop() -> None:
            stopped.append(True)
            own.abort()

        return RunHandle(self._scored(inner, stopped), stop)

    async def flush(self) -> None:
        """Return once no scoring is pending."""
        # A task done but not yet discarded would make `gather` return without a loop turn.
        while unfinished := [task for task in self._pending if not task.done()]:
            await asyncio.gather(*unfinished)

    def _report(self, error: BaseException) -> None:
        if self._on_error is not None:
            try:
                self._on_error(error)
            except Exception:
                # A failing on_error has nowhere left to report to.
                return

    async def _scored(
        self, inner: RunHandle, stopped: list[bool]
    ) -> AsyncGenerator[AgentEvent, None]:
        events: list[AgentEvent] = []
        async for event in inner:
            events.append(event)
            yield event
        if not stopped:
            self._ended(events)

    def _ended(self, events: list[AgentEvent]) -> None:
        started = next((e for e in events if isinstance(e, RunStarted)), None)
        last = events[-1] if events else None
        if started is None or not isinstance(last, RunFinished | RunFailed):
            return
        if isinstance(last, RunFinished) and last.stop_reason == "interrupted":
            return
        case = EvalCase(id=started.run_id)
        input = ScorerInput(case=case, events=events, result=result_from_events(events))
        try:
            chosen = self._sample(input)
        except Exception as error:
            self._report(error)
            return
        if not chosen:
            return
        if len(self._pending) >= self._max_pending:
            try:
                if self._on_drop is not None:
                    self._on_drop(started.run_id)
            except Exception as error:
                self._report(error)
            return
        task = asyncio.ensure_future(self._score(input, started.run_id))
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)

    async def _score(self, input: ScorerInput[EvalCase], run_id: str) -> None:
        scores: dict[str, ScoreResult] = {}
        for scorer in self._scorers:
            try:
                scores[scorer.name] = await scorer.score(input)
            except Exception as error:
                self._report(error)
                scores[scorer.name] = NotScored(not_scored=str(error), code="scorer_failed")
        try:
            link = None if self._link is None else self._link(run_id)
            records = feedback_from(run_id=run_id, scores=scores, clock=self._clock, link=link)
            sunk = self._sink(records)
            if sunk is not None:
                await sunk
        except Exception as error:
            self._report(error)


def scored_agent(
    agent: RunnableAgent,
    *,
    scorers: Sequence[Scorer[EvalCase]],
    sample: Callable[[ScorerInput[EvalCase]], bool],
    sink: Callable[[Sequence[Feedback]], Awaitable[None] | None],
    clock: Clock,
    link: Callable[[str], FeedbackLink] | None = None,
    max_pending: int = 64,
    on_error: Callable[[BaseException], None] | None = None,
    on_drop: Callable[[str], None] | None = None,
) -> ScoredAgent:
    """Wrap `agent` so that each run ending with `run.finished` or `run.error` is scored.

    `sample(run)` chooses the runs to score (no default rate); the scorers receive the case
    `EvalCase(id=run_id)`, and their results go to `sink` as feedback records, timed by `clock`
    and linked by `link(run_id)`. At most `max_pending` scorings are pending; beyond, a run is
    dropped and reported to `on_drop`. A run interrupted for approval is scored when its resume
    ends; a run closed early is not scored. A failing scorer, sink, sample or `on_drop` goes to
    `on_error`.
    """
    return ScoredAgent(agent, scorers, sample, sink, clock, link, max_pending, on_error, on_drop)
