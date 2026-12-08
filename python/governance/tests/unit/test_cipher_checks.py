# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What WebCrypto checks for the reference and the caller's AEAD factory does not.

A factory whose `decrypt` skips the tag, a factory that seals only the known-answer vector, a key
ring that gives a text key or a short key after valid ones, a plaintext that starts with the UTF-8
byte order mark `TextDecoder` drops, and an envelope text with `NaN`, which `JSON.parse` refuses.
"""

import json
from collections.abc import Awaitable
from pathlib import Path

from lugos.core import ConversationExchange, JsonValue, LugosError, json_text
from lugos.governance import EncryptOptions, encrypted
from lugos.governance._runtime.cipher import Place, open_sealed, seal
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, aes, one_key, sealing

PLACE = Place("conversation", "c", "input:r")
CAVP = (
    Path(__file__).resolve().parents[4]
    / "conformance"
    / "fixtures"
    / "governance"
    / "aes-256-gcm-cavp.json"
)


def first_vector() -> tuple[bytes, bytes]:
    """Return the key and the ciphertext with its tag of the CAVP excerpt's first vector with a
    plaintext: gcmEncryptExtIV256.rsp, [PTlen = 128] [AADlen = 128], Count = 0.
    """
    for vector in json.loads(CAVP.read_text("utf-8"))["vectors"]:
        if vector["file"] == "gcmEncryptExtIV256.rsp" and vector["ptBits"] == 128:
            return bytes.fromhex(vector["key"]), bytes.fromhex(vector["ct"] + vector["tag"])
    raise AssertionError("the CAVP excerpt has no 128-bit plaintext vector")


class FixedKey(AesGcm):
    """AES-256-GCM that ignores the key it is given and always uses the first vector's key."""

    def __init__(self, key: bytes) -> None:
        """Drop `key`."""
        super().__init__(first_vector()[0])


class Recorded:
    """A factory that returns the first vector's ciphertext and tag whatever it seals, and refuses
    to open anything.
    """

    def __init__(self, key: bytes) -> None:
        """Keep the recorded output."""
        self._sealed = first_vector()[1]

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return the recorded output."""
        return self._sealed

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Refuse."""
        raise ValueError("this factory opens nothing")


class RefusesAll(AesGcm):
    """AES-256-GCM whose `decrypt` refuses every value, valid ones included."""

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Refuse."""
        raise ValueError("this factory opens nothing")


class ChecksTagTail(AesGcm):
    """AES-256-GCM whose `decrypt` compares the tag less its first byte."""

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Open `data` when the last 15 bytes of its tag match."""
        plaintext = self.encrypt(nonce, data[:-16], None)[:-16]
        if self.encrypt(nonce, plaintext, associated_data)[-15:] != data[-15:]:
            raise ValueError("the tag does not match")
        return plaintext


class RemembersTags(AesGcm):
    """AES-256-GCM whose `decrypt` opens any ciphertext carrying a tag its `encrypt` produced."""

    def __init__(self, key: bytes) -> None:
        """Start with no tag."""
        super().__init__(key)
        self._tags: set[bytes] = set()

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Seal `data` and remember its tag."""
        sealed = super().encrypt(nonce, data, associated_data)
        self._tags.add(sealed[-16:])
        return sealed

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Open `data` when its tag is one already produced, whatever its ciphertext."""
        if data[-16:] not in self._tags:
            raise ValueError("the tag does not match")
        return super().encrypt(nonce, data[:-16], None)[:-16]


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


async def code_of(action: Awaitable[object]) -> str:
    """Return the code of the `LugosError` that `action` raises, or the name of another error."""
    try:
        await action
    except LugosError as error:
        return error.code
    except Exception as error:
        return type(error).__name__
    return "nothing raised"


class CipherChecksTest(OfflineAsyncTestCase):
    """The factory check, the key check, and what the reference's decoders accept and refuse."""

    async def test_factory_skipping_the_tag(self) -> None:
        """FR-PRT14: given an AEAD factory whose decrypt skips tag verification, when encrypted is
        built with it, then it fails with config_invalid before any seal
        """
        with self.assertRaises(LugosError) as raised:
            encrypted(memory_conversation_store(), EncryptOptions(keys=one_key(), aead=SkipsTag))
        self.assertEqual(raised.exception.code, "config_invalid")

    async def test_factory_sealing_only_the_known_answer(self) -> None:
        """Given AEAD factories that ignore their key, return the first CAVP vector's output
        whatever they seal, open nothing, compare the tag less its first byte, or open any
        ciphertext carrying a tag they produced, when encrypted is built with each, then it fails
        with config_invalid before any seal
        """
        for factory in (FixedKey, Recorded, RefusesAll, ChecksTagTail, RemembersTags):
            with self.subTest(factory.__name__):
                ring = one_key()
                with self.assertRaises(LugosError) as raised:
                    encrypted(memory_conversation_store(), EncryptOptions(keys=ring, aead=factory))
                self.assertEqual(raised.exception.code, "config_invalid")
                self.assertEqual(ring.currents, [])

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

    async def test_short_key_after_a_valid_one(self) -> None:
        """Given one store that sealed under 32-byte keys, when the ring's current key moves to a
        16-byte key and a value is written, then when the ring gives 16 bytes for a key id it
        sealed under and the store is read, then both fail with config_invalid and nothing is
        written
        """
        ring = Ring({"k1": aes(), "k2": aes()}, "k1")
        inner = memory_conversation_store(fixed_clock(0))
        conversations = encrypted(inner, sealing(ring))
        await conversations.append("c", ConversationExchange(run_id="r1", input="a", output="b"))
        ring.use("k2")
        await conversations.append("c", ConversationExchange(run_id="r2", input="c", output="d"))
        opened = await conversations.load("c", 2)
        self.assertEqual([held.run_id for held in opened], ["r1", "r2"])

        ring.keys["k3"] = aes()[:16]
        ring.use("k3")
        exchange = ConversationExchange(run_id="r3", input="e", output="f")
        self.assertEqual(await code_of(conversations.append("c", exchange)), "config_invalid")
        self.assertEqual(len(await inner.load("c", 3)), 2)

        ring.keys["k2"] = ring.keys["k2"][:16]
        self.assertEqual(await code_of(conversations.load("c", 2)), "config_invalid")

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
