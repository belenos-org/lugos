# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Managed stores (ADR 0017, sections 2 to 5): core store ports that also delete, prune and list.

They act under an optional tenant scope. The run and approval shapes are `lugos.hitl`'s, generic
over their state and ask slots (ADR 0021, section 5); the conversation store's shape is declared
here, as `lugos.hitl` has none.
"""

from collections.abc import Sequence
from typing import Protocol, TypeAlias

from lugos.core import ConversationExchange
from lugos.hitl import LifecycleShape, ManagedApprovalStoreShape, ManagedRunStoreShape, ScopeShape

Lifecycle: TypeAlias = LifecycleShape
"""The lifecycle methods every managed store adds to its core port: delete, prune and list."""

ManagedRunStore: TypeAlias = ManagedRunStoreShape
"""A run store that also deletes, prunes and lists: it goes wherever a `RunStore` goes."""

ManagedApprovalStore: TypeAlias = ManagedApprovalStoreShape
"""An approval store that also deletes, prunes and lists, by run id."""


class ManagedConversationStore(LifecycleShape, Protocol):
    """A conversation store that also deletes, prunes and lists, by conversation."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation, in append order."""
        ...

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...
