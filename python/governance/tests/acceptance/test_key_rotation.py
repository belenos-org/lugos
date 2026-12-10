# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/key-rotation.test.ts
"""FR-GOV19 (ADR 0017, section 7): the encrypting wrapper reads the caller's keys at every
operation, so a key that leaves the ring stops opening its records and opens them again once it is
back. Test keys are drawn at run time.
"""

from lugos.core import ConversationExchange, LugosError
from lugos.governance import encrypted
from lugos.governance._domain.keys import envelope_of
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.keys import Ring, aes, sealing


class KeyRotationTest(OfflineAsyncTestCase):
    """encrypted stores."""

    async def test_key_leaves_and_comes_back(self) -> None:
        """given one sealed store whose ring rotates from k1 to k2, when k1 leaves the ring and then
        comes back, then the record sealed under k1 rejects store_key_unavailable while k1 is gone
        and opens again once it is back, and the record sealed under k2 opens throughout
        """
        k1 = aes()
        ring = Ring({"k1": k1, "k2": aes()}, "k1")
        inner = memory_conversation_store(fixed_clock(0))
        store = encrypted(inner, sealing(ring))

        def exchange(run_id: str) -> ConversationExchange:
            return ConversationExchange(run_id=run_id, input=f"in {run_id}", output=f"out {run_id}")

        await store.append("a", exchange("a/1"))
        ring.use("k2")
        await store.append("b", exchange("b/1"))

        async def kids(id: str) -> list[object]:
            held = await inner.load(id, 1)
            sealed = [envelope_of(field) for one in held for field in (str(one.input), one.output)]
            return [envelope and envelope["kid"] for envelope in sealed]

        self.assertEqual([await kids("a"), await kids("b")], [["k1", "k1"], ["k2", "k2"]])
        self.assertEqual(await store.load("a", 1), [exchange("a/1")])
        self.assertEqual(await store.load("b", 1), [exchange("b/1")])

        del ring.keys["k1"]
        with self.assertRaises(LugosError) as raised:
            await store.load("a", 1)
        self.assertEqual(raised.exception.code, "store_key_unavailable")
        self.assertEqual(await store.load("b", 1), [exchange("b/1")])

        ring.keys["k1"] = k1
        self.assertEqual(await store.load("a", 1), [exchange("a/1")])
        self.assertEqual(await store.load("b", 1), [exchange("b/1")])
