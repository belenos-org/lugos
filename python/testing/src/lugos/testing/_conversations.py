# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An in-memory `ConversationStore` for offline tests and examples (ADR 0007, section 3).

It is managed (ADR 0017, section 5): it also deletes, prunes and lists conversations, under a
tenant scope.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import Clock, ConversationExchange

from ._managed import (
    ListQueryShape,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
    check_prune,
    page,
    stamp,
    tenant_of,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class _Held:
    exchanges: tuple[ConversationExchange, ...]
    summary: SummaryShape


class MemoryConversationStore:
    """A managed `ConversationStore` held in memory; use `memory_conversation_store`."""

    def __init__(self, clock: Clock) -> None:
        """Start empty, stamping each append with `clock`."""
        self._clock = clock
        self._tenants: dict[str | None, dict[str, _Held]] = {}

    def _partition(self, scope: ScopeShape | None) -> dict[str, _Held]:
        return self._tenants.setdefault(tenant_of(scope), {})

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the id, in append order; [] for an unknown id."""
        held = self._partition(scope).get(conversation_id)
        return [] if held is None else list(held.exchanges[-last:])

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append one exchange, unless the id holds an exchange with the same `run_id`."""
        partition = self._partition(scope)
        stored = partition.get(conversation_id)
        if stored is not None and any(e.run_id == exchange.run_id for e in stored.exchanges):
            return
        updated_at = stamp(self._clock.now())
        labels = (
            dict((scope or {}).get("labels", {})) if stored is None else stored.summary["labels"]
        )
        partition[conversation_id] = _Held(
            exchanges=(*(() if stored is None else stored.exchanges), exchange),
            summary={"id": conversation_id, "updated_at": updated_at, "labels": labels},
        )

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the conversation; `missing` when there is none."""
        return "missing" if self._partition(scope).pop(id, None) is None else "ok"

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the conversations last appended to before `before`; return their ids."""
        check_prune(query)
        partition = self._partition(scope)
        old = [id for id, held in partition.items() if held.summary["updated_at"] < query["before"]]
        deleted = old[: query.get("limit", len(old))]
        for id in deleted:
            del partition[id]
        return deleted

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """Return one page of conversation summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        return page([held.summary for held in self._partition(scope).values()], query)


class _ZeroClock:
    def now(self) -> int:
        return 0


def memory_conversation_store(clock: Clock | None = None) -> MemoryConversationStore:
    """Return an empty in-memory `ConversationStore`.

    `load` returns the last `last` exchanges of the id (a positive integer, as the core passes it)
    in append order, and [] for an unknown id; `append` stores nothing when the id already holds
    an exchange with the same `run_id`. It is also a managed store: every method takes a keyword
    `scope` whose tenant is a partition of its own, the unscoped one included; `delete`, `prune`
    and `list` act on conversations, and a conversation's `updated_at` is the time of its last
    append, read from `clock` (0 when no clock is given).
    """
    return MemoryConversationStore(_ZeroClock() if clock is None else clock)
