# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/sealed-not-json.test.ts
"""A sealed value that authenticates but is not JSON (ADR 0021, sections 3 and 6; lugos-59j).

A writer holding the caller's key sealed text that no JSON parser reads. Opening it fails like any
value that does not open, `store_decrypt_failed`, and the failure carries none of the plaintext,
which a parser's own error would quote (divergence D-45: neither a cause nor a context). The
envelope is sealed here by hand with the test cipher and the associated data of its place. The key
is drawn at run time.
"""

import base64
import secrets
import traceback

from lugos.core import ConversationExchange, JsonValue, LugosError, json_text
from lugos.governance import encrypted
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, aes, sealing

PLAINTEXT = "secret-Ada-plaintext"
WORDS = ("secret", "Ada", "plaintext")


def base64url(data: bytes) -> str:
    """Return the unpadded base64url text of `data`."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sealed_by_hand(key: bytes, field: str, text: str) -> dict[str, JsonValue]:
    """Return an envelope of `k1` sealing `text` with `key` at `field` of conversation `c`."""
    iv = secrets.token_bytes(12)
    associated = json_text([1, "k1", "conversation", None, "c", field]).encode()
    sealed = AesGcm(key).encrypt(iv, text.encode(), associated)
    return {"v": 1, "kid": "k1", "iv": base64url(iv), "ct": base64url(sealed)}


class SealedNotJsonTest(OfflineAsyncTestCase):
    """A sealed plaintext that is not JSON."""

    async def test_sealed_not_json(self) -> None:
        """given a conversation exchange whose input, then output, is sealed under the key of the
        ring at its place from a plaintext that is not JSON, when the conversation is loaded
        through encrypted, then it rejects store_decrypt_failed with the message the sealed
        <field> of conversation record c failed to open, with no cause, and nothing it carries
        holds a word of the plaintext
        """
        key = aes()
        ring = Ring({"k1": key}, "k1")
        for bad in ("input:r1", "output:r1"):

            def seal(field: str, value: str, bad: str = bad) -> dict[str, JsonValue]:
                return sealed_by_hand(key, field, PLAINTEXT if field == bad else json_text(value))

            inner = memory_conversation_store(fixed_clock(0))
            exchange = ConversationExchange(
                run_id="r1",
                input=json_text(seal("input:r1", "hello")),
                output=seal("output:r1", "world"),
            )
            await inner.append("c", exchange)

            with self.assertRaises(LugosError) as raised:
                await encrypted(inner, sealing(ring)).load("c", 1)
            error = raised.exception
            self.assertEqual(error.code, "store_decrypt_failed", bad)
            expected = f"the sealed {bad} of conversation record c failed to open"
            self.assertEqual(error.message, expected)
            self.assertEqual(str(error), expected)
            self.assertIsNone(error.__cause__, bad)
            self.assertIsNone(error.__context__, bad)
            shown = "".join(traceback.format_exception(error)) + repr(error) + repr(vars(error))
            for word in WORDS:
                self.assertNotIn(word, shown, f"{bad}: {word}")
