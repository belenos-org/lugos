# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A prompt source that keeps serving while its source is slow or down (ADR 0015, section 8)."""

import asyncio
import inspect
import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Generic, TypeVar

from lugos.core import AbortSignal, Clock, LugosConfigError, LugosError, json_text

from .prompt_source import Prompt, PromptRef, PromptSource

Ref = TypeVar("Ref", bound=PromptRef)
Got = TypeVar("Got", bound=Prompt)


def _answered(error: BaseException) -> bool:
    """Whether the source answered: a missing prompt or a bad reference, never replaced."""
    return isinstance(error, LugosError) and error.code in ("prompt_not_found", "config_invalid")


def _retrieved(flight: "asyncio.Future[Got]") -> None:
    """Mark a failed source call as seen, so that an abandoned one is never reported."""
    if not flight.cancelled():
        flight.exception()


async def _race(flight: "asyncio.Future[Got]", signal: AbortSignal | None) -> Got:
    """Settle as `flight`, or raise `signal.reason` once it aborts, leaving `flight` running."""
    if signal is None:
        return await asyncio.shield(flight)
    waiter = asyncio.ensure_future(signal.wait())
    try:
        await asyncio.wait((flight, waiter), return_when=asyncio.FIRST_COMPLETED)
    finally:
        waiter.cancel()
    signal.throw_if_aborted()
    return flight.result()


@dataclass(frozen=True, slots=True, eq=False)
class _CachedSource(Generic[Ref, Got]):
    _source: PromptSource[Ref, Got]
    _max_age_ms: float
    _clock: Clock
    _fallback: Callable[[Ref], Got | Awaitable[Got]] | None
    _on_error: Callable[[BaseException], None] | None
    _entries: dict[str, tuple[Got, int]]
    _flights: dict[str, "asyncio.Future[Got]"]

    def _fetch(self, key: str, ref: Ref) -> "asyncio.Future[Got]":
        """Return the source call of `key` in flight, started if none is; it gets no signal."""
        running = self._flights.get(key)
        if running is not None:
            return running

        async def flight() -> Got:
            try:
                prompt = await self._source.get(ref)
                self._entries[key] = (prompt, self._clock.now())
                return prompt
            finally:
                del self._flights[key]

        started = asyncio.ensure_future(flight())
        started.add_done_callback(_retrieved)
        self._flights[key] = started
        return started

    def _revalidated(self, flight: "asyncio.Future[Got]") -> None:
        """No one awaits a revalidation: a raising `on_error` is swallowed."""
        error = None if flight.cancelled() else flight.exception()
        if error is not None and self._on_error is not None:
            try:
                self._on_error(error)
            except Exception:
                return

    async def get(self, ref: Ref, signal: AbortSignal | None = None) -> Got:
        if signal is not None:
            signal.throw_if_aborted()
        if ref.version is not None and ref.label is not None:
            raise LugosConfigError(
                "cachedPromptSource: a reference names a version or a label, not both"
            )
        key = json_text([ref.name, ref.version, ref.label])
        entry = self._entries.get(key)
        if entry is not None:
            prompt, at = entry
            stale = ref.version is None and self._clock.now() - at >= self._max_age_ms
            if stale and key not in self._flights:
                self._fetch(key, ref).add_done_callback(self._revalidated)
            return prompt
        try:
            return await _race(self._fetch(key, ref), signal)
        except Exception as error:
            if signal is not None:
                signal.throw_if_aborted()
            if self._fallback is None or _answered(error):
                raise
            if self._on_error is not None:
                self._on_error(error)
            bundled = self._fallback(ref)
            return await bundled if inspect.isawaitable(bundled) else bundled


def cached_prompt_source(
    source: PromptSource[Ref, Got],
    *,
    max_age_ms: float,
    clock: Clock,
    fallback: Callable[[Ref], Got | Awaitable[Got]] | None = None,
    on_error: Callable[[BaseException], None] | None = None,
) -> PromptSource[Ref, Got]:
    """Return a prompt source that caches what `source` resolves, by reference.

    A version is kept forever, a label or a bare name for `max_age_ms` (measured by `clock`), then
    served stale while one revalidation runs. Concurrent misses of one reference share one source
    call, which receives no signal: each caller races its own. `fallback(ref)`, a caller-bundled
    prompt, answers a miss whose source call fails, returned unmodified and never cached; not for
    `prompt_not_found`, `config_invalid`, or once the caller's signal aborts. `on_error` receives
    each failure no caller sees. Failures are never cached; the cache grows by one entry per
    distinct reference. Raises `LugosConfigError` unless `max_age_ms` is finite and ≥ 0.
    """
    if not (math.isfinite(max_age_ms) and max_age_ms >= 0):
        raise LugosConfigError(
            f"cachedPromptSource: maxAgeMs must be a finite number ≥ 0, got {max_age_ms}"
        )
    return _CachedSource(source, max_age_ms, clock, fallback, on_error, {}, {})
