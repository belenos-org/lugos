# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The Python cipher's own criteria (ADR 0021, section 6): IVs, keys, factories and failures.

lugos draws every IV; the caller's AEAD factory is checked once against two CAVP known-answer
vectors, so a factory of another cipher is refused before anything is sealed; a key that is not 32
bytes is refused where it is used. A value that does not open raises `store_decrypt_failed` with
neither a cause nor a context, so no plaintext travels with it.
"""

import base64
import inspect
import json
import traceback

import lugos.governance
from lugos.core import ConversationExchange, JsonValue, LugosError
from lugos.governance import Aead, CurrentKey, EncryptOptions, KeyRing, Scope, encrypted
from lugos.testing import OfflineAsyncTestCase, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.keys import Ring, aes, one_key, sealing

SECRET = "SECRET-PLAINTEXT"


class Aes128Like:
    """Right signature, wrong cipher: AES-GCM under a key built from the first 16 bytes only."""

    def __init__(self, key: bytes) -> None:
        """Keep half the key."""
        self._inner = AesGcm(key[:16] * 2)

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Seal under the wrong key."""
        return self._inner.encrypt(nonce, data, associated_data)

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Open under the wrong key."""
        return self._inner.decrypt(nonce, data, associated_data)


class ChaChaLike:
    """Right signature and lengths, wrong output: a keyed XOR stream with a 16-byte tag."""

    def __init__(self, key: bytes) -> None:
        """Keep the key."""
        self._key = key

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Return `data` XORed with the key, then 16 bytes."""
        stream = bytes(byte ^ self._key[index % 32] for index, byte in enumerate(data))
        return stream + nonce[:12] + associated_data[:4].ljust(4, b"\0")

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes) -> bytes:
        """Undo `encrypt`, without authentication."""
        return bytes(byte ^ self._key[index % 32] for index, byte in enumerate(data[:-16]))


def placed(associated_data: bytes | None) -> bool:
    """Whether `associated_data` is a place lugos sealed at, the JSON text of `[1, ...]`, rather
    than a known-answer vector's, which the factory must still open to pass the check.
    """
    return (associated_data or b"").startswith(b"[1,")


class Raising(AesGcm):
    """AES-256-GCM whose `decrypt` raises an error carrying the plaintext of any stored value."""

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Raise with the plaintext in the message."""
        plaintext = super().decrypt(nonce, data, associated_data)
        if not placed(associated_data):
            return plaintext
        raise RuntimeError(f"cannot open {plaintext!r}")


class NotJson(AesGcm):
    """AES-256-GCM whose `decrypt` gives text that is not JSON for any stored value."""

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return plaintext that no JSON parser reads."""
        plaintext = super().decrypt(nonce, data, associated_data)
        return f"{SECRET} {{".encode() if placed(associated_data) else plaintext


def unpadded(text: str) -> bytes:
    """Decode unpadded base64url."""
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def exchange(index: int) -> ConversationExchange:
    """Return the exchange of run `r<index>`, with the secret as its input."""
    return ConversationExchange(run_id=f"r{index}", input=SECRET, output={"n": index})


class CipherTest(OfflineAsyncTestCase):
    """IVs, keys, factories and decryption failures."""

    async def test_ivs_keys_and_factories(self) -> None:
        """FR-PRT14: given 1,000 values sealed under one key, a 16-byte key, an AES-128 factory
        and a ChaCha20 factory, when the IVs are collected and encrypted is built with each, then
        the IVs are all distinct and 12 bytes, no public API accepts an IV, and the 16-byte key
        and both wrong factories fail with config_invalid before any seal
        """
        inner = memory_conversation_store(fixed_clock(0))
        conversations = encrypted(inner, sealing(one_key()))
        for index in range(500):
            await conversations.append("c", exchange(index))
        ivs: list[bytes] = []
        for held in await inner.load("c", 500):
            ivs.append(unpadded(json.loads(str(held.input))["iv"]))
            output = held.output
            assert isinstance(output, dict) and isinstance(output["iv"], str)
            ivs.append(unpadded(output["iv"]))
        self.assertEqual(len(ivs), 1_000)
        self.assertEqual(len(set(ivs)), 1_000)
        self.assertTrue(all(len(iv) == 12 for iv in ivs))

        callers = (Aead, KeyRing)
        for name in lugos.governance.__all__:
            item = getattr(lugos.governance, name)
            members = [item, *vars(item).values()] if inspect.isclass(item) else [item]
            for member in members:
                if item in callers or not callable(member):
                    continue
                try:
                    parameters = inspect.signature(member).parameters
                except (TypeError, ValueError):
                    continue
                self.assertFalse({"iv", "nonce"} & set(parameters), f"{name}: {member!r}")

        for factory in (Aes128Like, ChaChaLike):
            ring = one_key()
            with self.assertRaises(LugosError) as raised:
                encrypted(inner, EncryptOptions(keys=ring, aead=factory))
            self.assertEqual(raised.exception.code, "config_invalid", factory.__name__)
            self.assertEqual(ring.currents, [])

        class Short:
            def current(self, scope: Scope | None) -> CurrentKey:
                return CurrentKey(id="short", key=aes()[:16])

            def by_id(self, id: str, scope: Scope | None) -> bytes | None:
                return None

        short: KeyRing = Short()
        empty = memory_conversation_store(fixed_clock(0))
        with self.assertRaises(LugosError) as raised:
            await encrypted(empty, sealing(short)).append("c", exchange(0))
        self.assertEqual(raised.exception.code, "config_invalid")
        self.assertEqual(await empty.load("c", 1), [])

    async def test_decrypt_failures(self) -> None:
        """FR-PRT16: given a Python factory whose decrypt raises any exception, a ciphertext
        shorter than 16 bytes, and a plaintext that is not JSON, when a sealed value is read, then
        store_decrypt_failed is raised after the except block, __cause__ and __context__ are None,
        and no plaintext is in the error
        """
        ring = Ring({"k1": aes()}, "k1")
        inner = memory_conversation_store(fixed_clock(0))
        await encrypted(inner, sealing(ring)).append("c", exchange(1))
        [held] = await inner.load("c", 1)
        envelope = held.output
        assert isinstance(envelope, dict) and isinstance(envelope["ct"], str)
        short: JsonValue = {**envelope, "ct": envelope["ct"][:20]}
        self.assertLess(len(unpadded(envelope["ct"][:20])), 16)
        truncated = memory_conversation_store(fixed_clock(0))
        await truncated.append(
            "c", ConversationExchange(run_id="r1", input=held.input, output=short)
        )

        for store, factory in ((inner, Raising), (truncated, AesGcm), (inner, NotJson)):
            with self.assertRaises(LugosError) as raised:
                await encrypted(store, EncryptOptions(keys=ring, aead=factory)).load("c", 1)
            error = raised.exception
            self.assertEqual(error.code, "store_decrypt_failed", factory.__name__)
            self.assertIsNone(error.__cause__)
            self.assertIsNone(error.__context__)
            shown = "".join(traceback.format_exception(error)) + repr(error) + str(error)
            self.assertNotIn(SECRET, shown)
            self.assertNotIn("SECRET", repr(vars(error)))
