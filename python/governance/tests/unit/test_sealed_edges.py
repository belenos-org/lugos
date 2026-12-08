# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What the reference allows but its tests do not exercise: a factory that raises on the
known-answer vector, sealed JSON a slot cannot hold, and plaintext JSON that ECMAScript refuses.
"""

from dataclasses import replace

from lugos.core import (
    ApprovalRecord,
    ConversationExchange,
    JsonValue,
    LugosError,
    json_text,
)
from lugos.governance import EncryptOptions, Scope, encrypted
from lugos.governance._domain.keys import envelope_of
from lugos.governance._runtime.cipher import Place, open_sealed, seal
from lugos.hitl import memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, one_key, sealing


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
