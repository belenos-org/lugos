# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What the reference allows but its tests do not exercise: a factory that raises on the
known-answer vector, sealed JSON a slot cannot hold, plaintext JSON that ECMAScript refuses,
erasure by subject over encrypted stores of several tenants and subjects, and a key that leaves the
ring and comes back.
"""

from dataclasses import replace

from lugos.core import (
    ApprovalRecord,
    ConversationExchange,
    JsonValue,
    LugosError,
    json_text,
)
from lugos.governance import EncryptOptions, ForgetStores, Scope, encrypted, forget, scoped
from lugos.governance._domain.keys import envelope_of
from lugos.governance._runtime.cipher import Place, open_sealed, seal
from lugos.hitl import memory_approval_store, memory_run_store
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, aes, one_key, sealing
from ..support.runs import MovableClock, approved_run


class Failing:
    """A factory whose AEAD raises on every use."""

    def __init__(self, key: bytes) -> None:
        """Ignore the key."""

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Raise."""
        raise RuntimeError("no cipher here")

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Raise."""
        raise RuntimeError("no cipher here")


class NotANumber(AesGcm):
    """AES-256-GCM whose `decrypt` gives `NaN`, which `JSON.parse` refuses, for any stored value:
    one whose associated data is a place, the JSON text of `[1, ...]`.
    """

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return `NaN`."""
        plaintext = super().decrypt(nonce, data, associated_data)
        return b"NaN" if (associated_data or b"").startswith(b"[1,") else plaintext


async def sealed_at(ring: Ring, place: Place, value: JsonValue, scope: Scope | None = None) -> str:
    """Return the JSON text of `value` sealed at `place`."""
    return json_text(await seal(value, ring, AesGcm, scope, place))


class SealedEdgesTest(OfflineAsyncTestCase):
    """Edges of the cipher and the wrappers."""

    async def test_factory_raising(self) -> None:
        """A factory that raises on the known-answer vector is refused with config_invalid."""
        with self.assertRaises(LugosError) as raised:
            encrypted(memory_conversation_store(), EncryptOptions(keys=one_key(), aead=Failing))
        self.assertEqual(raised.exception.code, "config_invalid")

    async def test_slots(self) -> None:
        """Sealed JSON that is not a string in a string slot, or not an elicitation in an ask
        slot, is wire_invalid; NaN in a plaintext is store_decrypt_failed.
        """
        ring = one_key()
        inner = memory_conversation_store(fixed_clock(0))
        input = await sealed_at(ring, Place("conversation", "c", "input:r"), 5)
        output = await sealed_at(ring, Place("conversation", "c", "output:r"), "o")
        await inner.append("c", ConversationExchange(run_id="r", input=input, output=output))
        with self.assertRaises(LugosError) as raised:
            await encrypted(inner, sealing(ring)).load("c", 1)
        self.assertEqual(raised.exception.code, "wire_invalid")
        with self.assertRaises(LugosError) as raised:
            await encrypted(inner, EncryptOptions(keys=ring, aead=NotANumber)).load("c", 1)
        self.assertEqual(raised.exception.code, "store_decrypt_failed")

        approvals = memory_approval_store(fixed_clock(0), opaque=True)
        ask = await seal(
            ["not", "an", "ask"], ring, AesGcm, None, Place("approval", "q", "elicitation")
        )
        held = ApprovalRecord(
            request_id="q",
            run_id="r",
            assignees=(),
            created_at=0,
            expires_at=1,
            status="pending",
            version=0,
        )
        await encrypted(approvals, sealing(ring)).put(held)
        stored = await approvals.get("q")
        assert stored is not None
        approvals = memory_approval_store(fixed_clock(0), opaque=True)
        await approvals.put(replace(stored, elicitation=ask))
        with self.assertRaises(LugosError) as raised:
            await encrypted(approvals, sealing(ring)).get("q")
        self.assertEqual(raised.exception.code, "wire_invalid")

    async def test_envelope_of(self) -> None:
        """JSON text that holds no object is no envelope."""
        self.assertIsNone(envelope_of("[1]"))
        with self.assertRaises(LugosError) as raised:
            await open_sealed("[1]", one_key(), AesGcm, None, Place("run", "r", "state"))
        self.assertEqual(raised.exception.code, "store_decrypt_failed")

    async def test_forget_over_sealed_stores(self) -> None:
        """Given encrypted memory stores holding, for subjects u1 and u2 in tenant A and u1 in
        tenant B, a durable run, its approval and an exchange each, when forget runs for u1 in A
        over the encrypted stores, then every record of u1 in A is gone and the records of u2 and
        of tenant B are unchanged, sealed as they were, and still open
        """
        clock = MovableClock(1_000)
        options = sealing(one_key())
        inner_runs = memory_run_store(clock, opaque=True)
        inner_approvals = memory_approval_store(clock, opaque=True)
        inner_conversations = memory_conversation_store(clock)
        runs = encrypted(inner_runs, options)
        approvals = encrypted(inner_approvals, options)
        conversations = encrypted(inner_conversations, options)
        held: list[tuple[str, str, str]] = []
        for index, (tenant, subject) in enumerate([("A", "u1"), ("A", "u2"), ("B", "u1")]):
            scope: Scope = {"tenant": tenant, "labels": {"subject": subject}}
            approved = await approved_run(
                runs=scoped(runs, scope),
                approvals=scoped(approvals, scope),
                conversations=scoped(conversations, scope),
                clock=clock,
                prefix=f"run{index}-",
                conversation_id=f"c-{subject}",
            )
            held.append((tenant, approved.run_id, f"c-{subject}"))

        async def others() -> list[object]:
            records: list[object] = []
            for tenant, run_id, conversation_id in held[1:]:
                scope: Scope = {"tenant": tenant}
                records += [
                    await inner_runs.load(run_id, scope=scope),
                    await inner_approvals.for_run(run_id, scope=scope),
                    await inner_conversations.load(conversation_id, 10, scope=scope),
                    await runs.load(run_id, scope=scope),
                    await approvals.for_run(run_id, scope=scope),
                    await conversations.load(conversation_id, 10, scope=scope),
                ]
            return records

        before = await others()
        self.assertNotIn(None, before)

        stores = ForgetStores(runs=runs, approvals=approvals, conversations=conversations)
        forgotten = await forget(stores, labels={"subject": "u1"}, scope={"tenant": "A"})

        first = held[0][1]
        self.assertEqual(
            (forgotten.runs, forgotten.approvals, forgotten.conversations),
            ([first], [first], ["c-u1"]),
        )
        for store in (inner_runs, inner_approvals, inner_conversations):
            page = await store.list(
                {"limit": 10, "labels": {"subject": "u1"}}, scope={"tenant": "A"}
            )
            self.assertEqual(page["items"], [])
        self.assertEqual(await others(), before)

    async def test_key_leaves_and_returns(self) -> None:
        """Given one sealed store whose ring rotates from k1 to k2, when k1 leaves the ring and then
        comes back, then the record sealed under k1 raises store_key_unavailable while k1 is gone
        and opens again once it is back, and the record sealed under k2 opens throughout.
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
            sealed = [envelope_of(field) for one in held for field in (one.input, one.output)]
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
