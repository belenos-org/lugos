# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Ports of the tests: a model port that calls back on each request, a conversation store."""

from collections.abc import AsyncIterator, Callable, Sequence

from lugos.core import (
    AbortSignal,
    ConversationExchange,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
)


class Reading:
    """A model port over `inner` that runs `read` as each request is made, before streaming."""

    def __init__(self, inner: ModelPort, read: Callable[[], None]) -> None:
        """Keep the inner port and the callback."""
        self._inner = inner
        self._read = read

    @property
    def id(self) -> str:
        """The inner port's id."""
        return self._inner.id

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Call back, then stream the inner port's reply."""
        self._read()
        return self._inner.stream(request, signal)


class MemoryConversationStore:
    """A conversation store over a dict: one exchange per run, the first one kept."""

    def __init__(self) -> None:
        """Start empty."""
        self.conversations: dict[str, list[ConversationExchange]] = {}

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the conversation's last `last` exchanges, in append order."""
        return list(self.conversations.get(conversation_id, []))[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        held = self.conversations.setdefault(conversation_id, [])
        if all(stored.run_id != exchange.run_id for stored in held):
            held.append(exchange)
