# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Ports, requests and caches the acceptance tests share, as the reference's tests declare them."""

import asyncio
from collections.abc import AsyncIterator, Callable, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TextPart,
    ToolSpec,
    UserMessage,
)

Behaviour = Callable[[ModelRequest, AbortSignal], AsyncIterator[ModelStreamPart]]
"""What a counting port answers each model call with."""


class Counting:
    """A port that counts its model calls and answers each with `behaviour`."""

    def __init__(self, id: str, behaviour: Behaviour) -> None:
        """Keep the id and the behaviour."""
        self.id = id
        self.calls = 0
        self._behaviour = behaviour

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Count the model call and answer it."""
        self.calls += 1
        return self._behaviour(request, signal)


def parts(*listed: ModelStreamPart) -> Behaviour:
    """Return a behaviour that yields `listed`, checking the signal before each part."""

    async def behaviour(
        _request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        for part in listed:
            signal.throw_if_aborted()
            yield part

    return behaviour


def throwing(error: BaseException) -> Behaviour:
    """Return a behaviour that raises `error` before its first part."""

    async def behaviour(
        _request: ModelRequest, _signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        raise error
        yield  # pragma: no cover - makes this an async generator

    return behaviour


def request(
    *,
    text: str = "Hi",
    tools: Sequence[ToolSpec] = (),
    temperature: float | None = None,
    max_output_tokens: int | None = None,
) -> ModelRequest:
    """Return a request from the user saying `text`, with no tool by default."""
    return ModelRequest(
        messages=(UserMessage(content=(TextPart(text=text),)),),
        tools=tuple(tools),
        temperature=temperature,
        max_output_tokens=max_output_tokens,
    )


async def collect(
    port: ModelPort, req: ModelRequest | None = None, signal: AbortSignal | None = None
) -> tuple[list[ModelStreamPart], BaseException | None]:
    """Stream one model call: the parts yielded, and the error it raised, if any."""
    out: list[ModelStreamPart] = []
    try:
        async for part in port.stream(req or request(), signal or AbortController().signal):
            out.append(part)
    except Exception as error:
        return out, error
    return out, None


async def settle() -> None:
    """Let started background work run: a few turns of the event loop."""
    for _ in range(5):
        await asyncio.sleep(0)


class MemoryCache:
    """A cache over a dict that records every key read and every write."""

    def __init__(self) -> None:
        """Start empty."""
        self.entries: dict[str, Sequence[ModelStreamPart]] = {}
        self.reads: list[str] = []
        self.writes: list[tuple[str, Sequence[ModelStreamPart]]] = []

    async def get(self, key: str) -> Sequence[ModelStreamPart] | None:
        """Record the read and return the entry."""
        self.reads.append(key)
        return self.entries.get(key)

    async def set(self, key: str, parts: Sequence[ModelStreamPart]) -> None:
        """Record the write and keep the entry."""
        self.writes.append((key, parts))
        self.entries[key] = parts


class Unhandled:
    """Collects what the event loop reports as unhandled while installed on the running loop."""

    def __init__(self) -> None:
        """Install on the running loop."""
        self.reported: list[object] = []
        self._loop = asyncio.get_running_loop()
        self._previous = self._loop.get_exception_handler()
        self._loop.set_exception_handler(lambda _loop, context: self.reported.append(context))

    def close(self) -> None:
        """Restore the loop's handler."""
        self._loop.set_exception_handler(self._previous)
