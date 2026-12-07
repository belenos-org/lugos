# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A port that replays a stored reply instead of calling the model (ADR 0015, section 7)."""

import asyncio
import inspect
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from typing import Protocol

from lugos.core import (
    AbortSignal,
    FinishPart,
    LugosError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    json_text,
)

from .._domain.complete_reply import is_complete_reply
from .._domain.request_json import request_json
from .hash import sha256
from .streams import Parts, close

_ZERO = ReportedUsage(input_tokens=0, output_tokens=0)


class ModelCache(Protocol):
    """The caller's store of complete replies, by key. lugos ships no store and no lifetime."""

    def get(self, key: str) -> Awaitable[Sequence[ModelStreamPart] | None]:
        """Return the reply stored under `key`, or None."""
        ...

    def set(self, key: str, parts: Sequence[ModelStreamPart]) -> Awaitable[None]:
        """Store a complete reply under `key`."""
        ...


def _ignore(_error: BaseException) -> None:
    return


@dataclass(frozen=True, slots=True, eq=False)
class _Cached:
    _port: ModelPort
    _cache: ModelCache
    _key: Callable[[ModelRequest], str | Awaitable[str]] | None
    _report: Callable[[BaseException], None]
    _writes: set[asyncio.Future[None]]

    @property
    def id(self) -> str:
        return self._port.id

    async def _write(self, key: str, parts: Sequence[ModelStreamPart]) -> None:
        """Await `set`; no one awaits this, so a raising `on_error` is swallowed."""
        try:
            await self._cache.set(key, parts)
        except Exception as error:
            try:
                self._report(error)
            except Exception:
                return

    async def stream(self, request: ModelRequest, signal: AbortSignal) -> Parts:
        if self._key is None:
            key = sha256(json_text([self._port.id, request_json(request)]))
        else:
            chosen = self._key(request)
            key = await chosen if inspect.isawaitable(chosen) else chosen
        try:
            stored = await self._cache.get(key)
        except Exception as error:
            self._report(error)
            stored = None
        if is_complete_reply(stored):
            for part in stored or ():
                signal.throw_if_aborted()
                yield replace(part, usage=_ZERO) if isinstance(part, FinishPart) else part
            return
        if stored is not None:
            message = f"cachedModel: the entry under key {key} is not a complete reply"
            self._report(LugosError("cache_entry_invalid", message))
        received: list[ModelStreamPart] = []
        parts = self._port.stream(request, signal)
        try:
            async for part in parts:
                received.append(part)
                yield part
        finally:
            await close(parts)
        if is_complete_reply(received):
            # Started, not awaited: a slow or hanging cache never delays the run.
            write = asyncio.ensure_future(self._write(key, received))
            await asyncio.sleep(0)  # `set` starts before the stream ends, as in the reference
            self._writes.add(write)
            write.add_done_callback(self._writes.discard)


def cached_model(
    port: ModelPort,
    cache: ModelCache,
    *,
    key: Callable[[ModelRequest], str | Awaitable[str]] | None = None,
    on_error: Callable[[BaseException], None] | None = None,
) -> ModelPort:
    """Return a port that replays a stored reply instead of calling `port`.

    It stores only a complete reply (a `finish` with unified `stop` or `tool-calls` as its last
    part, JSON provider data), starts `set` when the stream ends without awaiting it, and replays
    with the `finish` usage set to zero. The default key is the SHA-256 hex of the JSON text of
    `[port.id, request]`, as the reference writes it. A failing cache, or an invalid stored entry
    (`cache_entry_invalid`), is a miss reported to `on_error`. `id` is the port's.
    """
    return _Cached(port, cache, key, on_error or _ignore, set())
