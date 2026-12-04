# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A minimal in-memory conversation store for core tests, as the reference's core tests keep."""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import ConversationExchange


@dataclass(frozen=True, slots=True)
class StoreCall:
    """A call to the store: `load` with its `last`, or `append` with its exchange."""

    method: Literal["load", "append"]
    id: str
    last: int | None = None
    exchange: ConversationExchange | None = None


class ConversationStoreDouble:
    """A store double that records its calls in `calls` (or in the shared `log`).

    `before_append` runs once an append started and is awaited before the exchange is stored;
    `fail` makes a method raise.
    """

    def __init__(
        self,
        log: list[str] | None = None,
        before_append: Callable[[], Awaitable[None]] | None = None,
        fail: Literal["load", "append"] | None = None,
    ) -> None:
        """Start empty."""
        self._log = log
        self._before_append = before_append
        self._fail = fail
        self.calls: list[StoreCall] = []
        self.exchanges: dict[str, list[ConversationExchange]] = {}

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges."""
        self.calls.append(StoreCall("load", conversation_id, last=last))
        if self._log is not None:
            self._log.append("load")
        if self._fail == "load":
            raise RuntimeError("the store is down")
        return self.exchanges.get(conversation_id, [])[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Store one exchange."""
        self.calls.append(StoreCall("append", conversation_id, exchange=exchange))
        if self._log is not None:
            self._log.append("append")
        if self._fail == "append":
            raise RuntimeError("the store is down")
        if self._before_append is not None:
            await self._before_append()
        self.exchanges.setdefault(conversation_id, []).append(exchange)
