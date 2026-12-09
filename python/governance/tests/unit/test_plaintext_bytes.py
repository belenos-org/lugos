# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""An authenticated plaintext that is not UTF-8, or that begins with a byte order mark (D-47).

No lugos writer seals one, but a writer holding the caller's key could (lugos-2nl). Python decodes
it as the reference does: an invalid byte becomes U+FFFD and a leading BOM is dropped, then the
JSON is read; Rust refuses both with `store_decrypt_failed`. The envelope is sealed here by hand
with the test cipher and the associated data of its place. The key is drawn at run time.
"""

import base64
import secrets

from lugos.core import ConversationExchange, JsonValue, json_text
from lugos.governance import encrypted
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, aes, sealing


def base64url(data: bytes) -> str:
    """Return the unpadded base64url text of `data`."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sealed_by_hand(key: bytes, field: str, plaintext: bytes) -> dict[str, JsonValue]:
    """Return an envelope of `k1` sealing `plaintext` with `key` at `field` of conversation `c`."""
    iv = secrets.token_bytes(12)
    associated = json_text([1, "k1", "conversation", None, "c", field]).encode()
    sealed = AesGcm(key).encrypt(iv, plaintext, associated)
    return {"v": 1, "kid": "k1", "iv": base64url(iv), "ct": base64url(sealed)}


async def opened_output(plaintext: bytes) -> JsonValue:
    """Return the output of conversation `c`, sealed from `plaintext`, loaded by `encrypted`."""
    key = aes()
    inner = memory_conversation_store(fixed_clock(0))
    exchange = ConversationExchange(
        run_id="r1",
        input=json_text(sealed_by_hand(key, "input:r1", json_text("hello").encode())),
        output=sealed_by_hand(key, "output:r1", plaintext),
    )
    await inner.append("c", exchange)
    loaded = await encrypted(inner, sealing(Ring({"k1": key}, "k1"))).load("c", 1)
    return loaded[0].output


class PlaintextBytesTest(OfflineAsyncTestCase):
    """A sealed plaintext that is not UTF-8 or begins with a BOM."""

    async def test_not_utf8(self) -> None:
        """given a conversation exchange whose output is sealed under the key of the ring at
        its place from the bytes 22 61 ff 62 22 (the JSON string "a<0xff>b", not UTF-8), when the
        conversation is loaded through encrypted, then its output is "a<U+FFFD>b", as in the
        reference, where Rust rejects store_decrypt_failed (divergence D-47)
        """
        self.assertEqual(await opened_output(bytes.fromhex("2261ff6222")), "a\ufffdb")

    async def test_bom(self) -> None:
        """given a conversation exchange whose output is sealed under the key of the ring at
        its place from the bytes ef bb bf 7b 7d (a byte order mark, then {}), when the conversation
        is loaded through encrypted, then its output is {}, as in the reference, where Rust rejects
        store_decrypt_failed (divergence D-47)
        """
        self.assertEqual(await opened_output(bytes.fromhex("efbbbf7b7d")), {})
