# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Cooperative abort: a controller, and the signal it fires once (ADR 0018, section 6)."""

import asyncio
import weakref
from collections.abc import Callable, Iterable


class AbortError(Exception):
    """The reason of an abort that gives none."""

    def __init__(self, message: str = "This operation was aborted") -> None:
        """Keep the message."""
        super().__init__(message)


class AbortSignal:
    """Fired at most once, by its `AbortController`. Read `aborted`, or await `wait()`."""

    def __init__(self) -> None:
        """Start unfired; only an `AbortController` fires it."""
        self._event = asyncio.Event()
        self._reason: BaseException | None = None
        # The signals `any` combined from this one, held weakly as the platform holds them, so that
        # a long-lived signal keeps nothing of a run once the run's own objects are gone.
        self._followers: dict[int, weakref.ref[_ControlledSignal]] = {}
        # The signals a combined signal follows; None for a signal its controller fires.
        self._sources: tuple[AbortSignal, ...] | None = None

    @property
    def aborted(self) -> bool:
        """Whether the signal has fired."""
        return self._reason is not None

    @property
    def reason(self) -> BaseException | None:
        """The reason given to `abort()`, or None while the signal has not fired."""
        return self._reason

    def throw_if_aborted(self) -> None:
        """Raise the reason itself, unwrapped, once the signal has fired."""
        if self._reason is not None:
            raise self._reason

    async def wait(self) -> None:
        """Return once the signal has fired."""
        await self._event.wait()

    @staticmethod
    def any(signals: Iterable["AbortSignal"]) -> "AbortSignal":
        """Return a signal that fires, with the same reason, as soon as one of `signals` fires."""
        # As with the platform's `AbortSignal.any`, `signals` hold the returned signal weakly: once
        # nothing else holds it they forget it, so a long-lived signal combined into every run, such
        # as a server's shutdown signal, keeps nothing of the runs that have ended.
        combined = _ControlledSignal()
        given = tuple(signals)
        fired = next((signal._reason for signal in given if signal._reason is not None), None)
        if fired is not None:
            combined.fire(fired)
            return combined
        # A combined signal is linked to the signals it follows, never to another combined one,
        # which nothing may hold once this call returns.
        sources: list[AbortSignal] = []
        for signal in given:
            for source in signal._sources or (signal,):
                if all(source is not each for each in sources):
                    sources.append(source)
        combined._sources = tuple(sources)
        key = id(combined)
        for source in sources:
            source._followers[key] = weakref.ref(combined, source._forget(key))
        return combined

    def _forget(self, key: int) -> "Callable[[weakref.ref[_ControlledSignal]], None]":
        followers = self._followers

        def forget(_gone: "weakref.ref[_ControlledSignal]") -> None:
            followers.pop(key, None)

        return forget


class _ControlledSignal(AbortSignal):
    def fire(self, reason: BaseException) -> None:
        if self._reason is None:
            self._reason = reason
            self._event.set()
            followers = list(self._followers.values())
            self._followers.clear()
            for follower in followers:
                combined = follower()
                if combined is not None:
                    combined.fire(reason)


class AbortController:
    """Owns one `AbortSignal` and fires it with `abort()`."""

    def __init__(self) -> None:
        """Make the controller and its unfired signal."""
        self._signal = _ControlledSignal()

    @property
    def signal(self) -> AbortSignal:
        """The signal this controller fires."""
        return self._signal

    def abort(self, reason: BaseException | None = None) -> None:
        """Fire the signal with `reason`, by default an `AbortError`; later aborts do nothing."""
        self._signal.fire(AbortError() if reason is None else reason)


def timeout_signal(ms: float) -> AbortSignal:
    """Return a signal that fires after `ms` milliseconds with a `TimeoutError`.

    The counterpart of the platform's `AbortSignal.timeout(ms)`: a deadline for a run, a model
    call or any wait that takes a signal. Its timer runs on the running event loop, so call it from
    a coroutine; nothing in lugos starts one on its own.
    """
    controller = AbortController()
    error = TimeoutError("The operation timed out.")
    asyncio.get_running_loop().call_later(ms / 1000, controller.abort, error)
    return controller.signal
