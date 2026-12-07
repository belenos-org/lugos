# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A port that falls back to the next port before the first part (ADR 0015, section 7)."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import TypeGuard

from lugos.core import AbortSignal, ErrorPart, LugosConfigError, ModelPort, ModelRequest

from .streams import Parts, close


def _is_object(value: object) -> TypeGuard[dict[str, object]]:
    """Say whether `value` is a JSON object, such as an error part's JSON data."""
    return isinstance(value, dict)


def _retryable(error: object) -> bool:
    """Say whether the failure says a later attempt may succeed, read structurally."""
    found = error.get("retryable") if _is_object(error) else getattr(error, "retryable", None)
    return found is True


@dataclass(frozen=True, slots=True, eq=False)
class _Fallback:
    _ports: Sequence[ModelPort]
    _should: Callable[[object], bool]
    _on: Callable[[object, ModelPort], None] | None

    @property
    def id(self) -> str:
        return self._ports[0].id

    def _switch(self, error: object, port: ModelPort, signal: AbortSignal) -> None:
        if self._on is not None:
            self._on(error, port)
        signal.throw_if_aborted()

    async def stream(self, request: ModelRequest, signal: AbortSignal) -> Parts:
        for index, port in enumerate(self._ports):
            last = index == len(self._ports) - 1
            try:
                parts = port.stream(request, signal)
                first = await anext(parts)
            except StopAsyncIteration:
                return
            except Exception as error:
                signal.throw_if_aborted()
                if last or not self._should(error):
                    raise
                self._switch(error, port, signal)
                continue
            try:
                if isinstance(first, ErrorPart) and (
                    signal.aborted or (not last and self._should(first.error))
                ):
                    signal.throw_if_aborted()
                    await close(parts)
                    self._switch(first.error, port, signal)
                    continue
                yield first
                async for part in parts:
                    yield part
                return
            finally:
                await close(parts)


def fallback_model(
    ports: Sequence[ModelPort],
    *,
    should_fall_back: Callable[[object], bool] | None = None,
    on_fall_back: Callable[[object, ModelPort], None] | None = None,
) -> ModelPort:
    """Return a port that tries `ports` in order.

    It moves to the next port only before the first part: when the current one raises, or yields
    an `error` part first, and `should_fall_back` (by default: `retryable` is True) accepts the
    failure. After any part, the stream passes through unchanged. On abort it raises
    `signal.reason` and calls no other port. The last port's failure surfaces in its own form.
    `on_fall_back(error, port)` is called at each switch. `id` is the first port's.
    """
    if not ports:
        raise LugosConfigError("fallbackModel needs at least one port")
    return _Fallback(tuple(ports), should_fall_back or _retryable, on_fall_back)
