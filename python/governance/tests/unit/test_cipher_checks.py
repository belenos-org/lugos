# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What WebCrypto checks for the reference and the caller's AEAD factory does not.

A factory whose `decrypt` skips the tag, a key ring that gives a text key, a plaintext that starts
with the UTF-8 byte order mark `TextDecoder` drops, and an envelope text with `NaN`, which
`JSON.parse` refuses.
"""

import json

from lugos.core import JsonValue, LugosError, json_text
from lugos.governance import EncryptOptions, encrypted
from lugos.governance._runtime.cipher import Place, open_sealed, seal
from lugos.testing import OfflineAsyncTestCase, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, one_key

PLACE = Place("conversation", "c", "input:r")


class SkipsTag(AesGcm):
    """AES-256-GCM whose `decrypt` returns the plaintext without checking the tag."""

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return the counter-mode plaintext of `data` less its tag, whatever the tag."""
        return self.encrypt(nonce, data[:-16], associated_data)[:-16]


class WithMark(AesGcm):
    """AES-256-GCM whose `encrypt` puts a UTF-8 byte order mark before the plaintext."""

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Seal the mark and `data`."""
        return super().encrypt(nonce, b"\xef\xbb\xbf" + data, associated_data)


class FailsToSeal(AesGcm):
    """AES-256-GCM whose `encrypt` raises for any plaintext but the known-answer vector's."""

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Raise unless `data` is 16 bytes long."""
        if len(data) != 16:
            raise OverflowError("the factory refuses this plaintext")
        return super().encrypt(nonce, data, associated_data)


class CipherChecksTest(OfflineAsyncTestCase):
    """The factory check, the key check, and what the reference's decoders accept and refuse."""

    async def test_factory_skipping_the_tag(self) -> None:
        """FR-PRT14: given an AEAD factory whose decrypt skips tag verification, when encrypted is
        built with it, then it fails with config_invalid before any seal
        """
        with self.assertRaises(LugosError) as raised:
            encrypted(memory_conversation_store(), EncryptOptions(keys=one_key(), aead=SkipsTag))
        self.assertEqual(raised.exception.code, "config_invalid")

    async def test_text_key(self) -> None:
        """FR-PRT14: given a key ring whose key is a text of 32 characters, when a value is sealed
        or opened, then it fails with config_invalid
        """
        good = one_key()
        sealed: JsonValue = json_text(await seal("v", good, AesGcm, None, PLACE))
        # json.loads gives a text where the ring's type says bytes, as a caller's untyped ring may.
        text: bytes = json.loads(json.dumps("k" * 32))
        ring = Ring({"k1": text}, "k1")
        with self.assertRaises(LugosError) as raised:
            await seal("v", ring, AesGcm, None, PLACE)
        self.assertEqual(raised.exception.code, "config_invalid")
        with self.assertRaises(LugosError) as raised:
            await open_sealed(sealed, ring, AesGcm, None, PLACE)
        self.assertEqual(raised.exception.code, "config_invalid")

    async def test_byte_order_mark(self) -> None:
        """FR-PRT12: given a plaintext that starts with a UTF-8 byte order mark, when it is
        opened, then the mark is dropped as TextDecoder drops it and the value opens
        """
        ring = one_key()
        sealed = await seal({"a": "é"}, ring, WithMark, None, PLACE)
        self.assertEqual(await open_sealed(sealed, ring, AesGcm, None, PLACE), {"a": "é"})

    async def test_envelope_with_nan(self) -> None:
        """FR-PRT16: given the JSON text of a valid envelope with a member holding NaN, when it is
        opened, then it fails with store_decrypt_failed as JSON.parse refuses it
        """
        ring = one_key()
        text = json_text(await seal("v", ring, AesGcm, None, PLACE))
        self.assertEqual(await open_sealed(text, ring, AesGcm, None, PLACE), "v")
        for constant in ("NaN", "Infinity", "-Infinity"):
            with self.assertRaises(LugosError) as raised:
                await open_sealed(text[:-1] + f',"x":{constant}}}', ring, AesGcm, None, PLACE)
            self.assertEqual(raised.exception.code, "store_decrypt_failed")

    async def test_encrypt_failure(self) -> None:
        """An exception of the factory's encrypt propagates as it is, as the reference's seal lets
        a rejection of crypto.subtle.encrypt propagate.
        """
        with self.assertRaises(OverflowError) as raised:
            await seal("a longer plaintext", one_key(), FailsToSeal, None, PLACE)
        self.assertEqual(str(raised.exception), "the factory refuses this plaintext")
