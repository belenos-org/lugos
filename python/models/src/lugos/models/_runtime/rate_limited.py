# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A port that waits for the caller's limiter before each model call (ADR 0015, section 7)."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    FinishPart,
    ModelPort,
    ModelRequest,
    ReportedUsage,
)

from .streams import Parts, close


@dataclass(frozen=True, slots=True, kw_only=True)
class RateLimiter:
    """The caller's limiter. lugos sets no rate, bucket, estimate or wait policy.

    `acquire(request, signal)` settles when the model call may start, and raises `signal.reason`
    on abort; it may return a `release`, called exactly once when the stream ends or the signal
    aborts. `record(usage, request)` receives a `finish` part's usage, when it has one, before
    that part is yielded.
    """

    acquire: Callable[[ModelRequest, AbortSignal], Awaitable[Callable[[], None] | None]]
    record: Callable[[ReportedUsage, ModelRequest], None] | None = None


@dataclass(frozen=True, slots=True, eq=False)
class _Limited:
    _port: ModelPort
    _limiter: RateLimiter

    @property
    def id(self) -> str:
        return self._port.id

    async def stream(self, request: ModelRequest, signal: AbortSignal) -> Parts:
        acquired = await self._limiter.acquire(request, signal)
        released = False

        def release() -> None:
            nonlocal released
            if not released:
                released = True
                if acquired is not None:
                    acquired()

        def on_abort(waiter: "asyncio.Future[None]") -> None:
            """No one awaits the abort: a `release` that raises there is swallowed."""
            if not waiter.cancelled():
                try:
                    release()
                except Exception:
                    return

        waiter: asyncio.Future[None] | None = None
        parts: Parts | None = None
        try:
            signal.throw_if_aborted()
            waiter = asyncio.ensure_future(signal.wait())
            waiter.add_done_callback(on_abort)
            parts = self._port.stream(request, signal)
            async for part in parts:
                record = self._limiter.record
                if isinstance(part, FinishPart) and part.usage is not None and record is not None:
                    record(part.usage, request)
                yield part
        finally:
            if waiter is not None:
                waiter.cancel()
            try:
                release()
            finally:
                if parts is not None:
                    await close(parts)


def rate_limited(port: ModelPort, limiter: RateLimiter) -> ModelPort:
    """Return a port that waits for `limiter.acquire` before calling `port`.

    It calls the `release` that `acquire` returns exactly once: when the stream ends in any way,
    an early `aclose()` included, or when the signal aborts, whichever comes first. `id` is the
    port's.
    """
    return _Limited(port, limiter)
