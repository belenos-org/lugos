# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The conversation store port."""

from collections.abc import Sequence
from typing import Protocol

from .._domain.run_state import ConversationExchange


class ConversationStore(Protocol):
    """Stores conversations as exchanges, so that a loaded history starts with a user message.

    `load` returns the last `last` exchanges in append order, none for an unknown id; ids are
    isolated from one another, and one `append` stores its exchange whole or not at all. An
    `append` whose `exchange.run_id` the conversation already holds stores nothing and returns, so
    that an append repeated after a crash keeps one exchange per run (ADR 0008, section 6).
    """

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the conversation's last `last` exchanges, in append order."""
        ...

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...
