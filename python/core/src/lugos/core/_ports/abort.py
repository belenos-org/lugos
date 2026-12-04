# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Cooperative abort: a controller, and the signal it fires once (ADR 0018, section 6)."""

import asyncio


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


class _ControlledSignal(AbortSignal):
    def fire(self, reason: BaseException) -> None:
        if self._reason is None:
            self._reason = reason
            self._event.set()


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
