# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Conversation stores with media inputs (M21, ADR 0026 §5; ADR 0025 §5).

A conversation store keeps an exchange whose input is a list of parts, media included, whole.
The contract's case of whole exchanges holds one: it passes on the memory store and fails on a
planted store that keeps a text input only.
"""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import ConversationExchange, TextPart
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    conversation_store_contract,
    memory_conversation_store,
)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the failing cases."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class TextOnly:
    """A store written for text inputs: it keeps the text of an input of parts."""

    def __init__(self) -> None:
        """Start empty, over a memory store."""
        self._inner = memory_conversation_store()

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return what the memory store holds."""
        return await self._inner.load(conversation_id, last)

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append the exchange with its input reduced to its text."""
        input = exchange.input
        text = (
            input
            if isinstance(input, str)
            else "".join(part.text if isinstance(part, TextPart) else "" for part in input)
        )
        await self._inner.append(conversation_id, replace(exchange, input=text))


class ConversationPartsTest(OfflineAsyncTestCase):
    """conversation_store_contract with media inputs."""

    async def test_conversation_parts(self) -> None:
        """FR-PMD13: given conversation_store_contract with its parts-input exchange, when it runs
        against memory_conversation_store and against a planted store that stores the input as
        text, then the memory store passes every case and the planted store fails the case of
        whole exchanges alone
        """
        self.assertEqual(await failing(conversation_store_contract(memory_conversation_store)), [])
        self.assertEqual(
            await failing(conversation_store_contract(TextOnly)),
            ["load: returns the exchanges whole, in append order"],
        )

    async def test_conversation_store_contract_with_media_inputs(self) -> None:
        """FR-MED10: given conversationStoreContract, when it runs against memoryConversationStore
        and against a planted store that keeps a text input only, then the memory store passes
        every case, and the planted store fails the case of whole exchanges alone
        """
        self.assertEqual(await failing(conversation_store_contract(memory_conversation_store)), [])
        self.assertEqual(
            await failing(conversation_store_contract(TextOnly)),
            ["load: returns the exchanges whole, in append order"],
        )
