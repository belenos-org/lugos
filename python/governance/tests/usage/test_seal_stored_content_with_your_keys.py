# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts
"""Seal stored content with your keys.

Task: keep conversation content sealed in your database with your own keys. `encrypted` wraps a
managed store: it seals content on the way in and opens it on the way out, while ids, times and
labels stay clear so that the store can still filter and order. Rotation needs no migration: new
writes use the current key, older values open by their key id.

lugos ships no cipher: `aead` is your AES-256-GCM, `cryptography`'s `AESGCM` in production; this
test passes the test-only cipher of `tests/support/aes_gcm.py`.
"""

import os

from lugos.core import ConversationExchange, LugosError
from lugos.governance import CurrentKey, EncryptOptions, Scope, encrypted
from lugos.hitl import memory_run_store
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm


class RotatingKeys:
    """Your vault: the key that seals now, and every key that may still open."""

    def __init__(self) -> None:
        """Start with the key `2026-1`."""
        self.keys = {"2026-1": os.urandom(32)}
        self.current_id = "2026-1"

    def current(self, scope: Scope | None) -> CurrentKey:
        """Return the key that seals."""
        return CurrentKey(id=self.current_id, key=self.keys[self.current_id])

    def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return the key of `id`, if it is still held."""
        return self.keys.get(id)


class SealStoredContentWithYourKeysTest(OfflineAsyncTestCase):
    """Seal stored content with your keys."""

    async def test_seal(self) -> None:
        """given a conversation store wrapped with encrypted and a key ring that rotates, when
        exchanges are appended before and after the rotation, then they read back in clear, the
        database holds no content, and a value moved to another conversation is refused
        """
        ring = RotatingKeys()
        options = EncryptOptions(keys=ring, aead=AesGcm)

        # `database` stands for your adapter; the application only ever uses `conversations`.
        database = memory_conversation_store(fixed_clock(0))
        conversations = encrypted(database, options)
        await conversations.append(
            "ada/1",
            ConversationExchange(run_id="r1", input="My card ends 4242.", output="Noted."),
        )

        # Rotate: the new key seals new writes, the old one still opens old values.
        ring.keys["2026-2"] = os.urandom(32)
        ring.current_id = "2026-2"
        await conversations.append(
            "ada/1", ConversationExchange(run_id="r2", input="Thanks.", output="You are welcome.")
        )

        self.assertEqual(
            await conversations.load("ada/1", 10),
            [
                ConversationExchange(run_id="r1", input="My card ends 4242.", output="Noted."),
                ConversationExchange(run_id="r2", input="Thanks.", output="You are welcome."),
            ],
        )
        stored = await database.load("ada/1", 10)
        self.assertNotIn("4242", repr(stored))
        self.assertEqual([exchange.run_id for exchange in stored], ["r1", "r2"])

        # Each sealed value is bound to its place: copied into another conversation, it does not
        # open.
        await database.append("bob/1", stored[0])
        with self.assertRaises(LugosError) as refused:
            await conversations.load("bob/1", 1)
        self.assertEqual(refused.exception.code, "store_decrypt_failed")

        # Run and approval stores are wrapped the same way, over inner stores built to hold sealed
        # values: `memory_run_store(opaque=True)` here, your run table in production.
        runs = encrypted(memory_run_store(fixed_clock(0), opaque=True), options)
        self.assertIsNone(await runs.load("r1"))
