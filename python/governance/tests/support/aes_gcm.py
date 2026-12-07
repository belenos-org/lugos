# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A test-only AES-256-GCM (FIPS 197, NIST SP 800-38D), the AEAD factory of the governance tests.

TEST ONLY: it is neither constant-time nor reviewed, runs in pure Python and is never exported.
lugos ships no cipher: an application passes `cryptography`'s `AESGCM` or another AES-256-GCM
(ADR 0021, section 6). It takes a 32-byte key, a 12-byte nonce and a 16-byte tag, and is checked
against the CAVP excerpt of `conformance/fixtures/governance/aes-256-gcm-cavp.json` (FR-PRT13).
"""


def _xtime(byte: int) -> int:
    """Multiply `byte` by x in GF(2^8)."""
    byte <<= 1
    return byte ^ 0x11B if byte & 0x100 else byte


def _sbox() -> list[int]:
    """Return the AES S-box: the multiplicative inverse in GF(2^8), then the affine map."""
    exp, log, value = [0] * 255, [0] * 256, 1
    for power in range(255):
        exp[power], log[value] = value, power
        value ^= _xtime(value)
    box: list[int] = []
    for byte in range(256):
        inverse = 0 if byte == 0 else exp[(255 - log[byte]) % 255]
        rotated = inverse
        for shift in range(1, 5):
            rotated ^= ((inverse << shift) | (inverse >> (8 - shift))) & 0xFF
        box.append(rotated ^ 0x63)
    return box


_SBOX = _sbox()


def _round_keys(key: bytes) -> list[list[int]]:
    """Return the 15 round keys of AES-256, 16 bytes each."""
    words = [list(key[index : index + 4]) for index in range(0, 32, 4)]
    rcon = 1
    for index in range(8, 60):
        word = list(words[index - 1])
        if index % 8 == 0:
            word = [_SBOX[byte] for byte in word[1:] + word[:1]]
            word[0] ^= rcon
            rcon = _xtime(rcon)
        elif index % 8 == 4:
            word = [_SBOX[byte] for byte in word]
        words.append([a ^ b for a, b in zip(words[index - 8], word, strict=True)])
    flat = [byte for word in words for byte in word]
    return [flat[round * 16 : round * 16 + 16] for round in range(15)]


def _encrypt_block(keys: list[list[int]], block: bytes) -> bytes:
    """Encrypt one 16-byte block, the state in column-major order."""
    state = [byte ^ key for byte, key in zip(block, keys[0], strict=True)]
    for round in range(1, 15):
        state = [_SBOX[byte] for byte in state]
        state = [state[(index + 4 * (index % 4)) % 16] for index in range(16)]
        if round < 14:
            mixed: list[int] = []
            for column in range(4):
                a = state[column * 4 : column * 4 + 4]
                total = a[0] ^ a[1] ^ a[2] ^ a[3]
                mixed += [a[row] ^ total ^ _xtime(a[row] ^ a[(row + 1) % 4]) for row in range(4)]
            state = mixed
        state = [byte ^ key for byte, key in zip(state, keys[round], strict=True)]
    return bytes(state)


def _multiply(x: int, y: int) -> int:
    """Multiply two elements of GF(2^128) in GCM's bit order."""
    product, reduction = 0, 0xE1 << 120
    for bit in range(127, -1, -1):
        if (x >> bit) & 1:
            product ^= y
        y = (y >> 1) ^ reduction if y & 1 else y >> 1
    return product


class InvalidTagError(Exception):
    """The tag does not authenticate the ciphertext and associated data."""


class AesGcm:
    """AES-256-GCM over one key, with `cryptography`'s `AESGCM` method signatures. Test only."""

    def __init__(self, key: bytes) -> None:
        """Expand `key`, which must be 32 bytes."""
        if len(key) != 32:
            raise ValueError("AES-256-GCM takes a 32-byte key")
        self._keys = _round_keys(key)
        self._hash_key = int.from_bytes(_encrypt_block(self._keys, bytes(16)), "big")

    def _ctr(self, nonce: bytes, data: bytes) -> bytes:
        """XOR `data` with the key stream from counter 2 (counter 1 masks the tag)."""
        out = bytearray()
        for index in range(0, len(data), 16):
            counter = nonce + (index // 16 + 2).to_bytes(4, "big")
            stream = _encrypt_block(self._keys, counter)
            out += bytes(a ^ b for a, b in zip(data[index : index + 16], stream, strict=False))
        return bytes(out)

    def _tag(self, nonce: bytes, aad: bytes, ciphertext: bytes) -> bytes:
        """GHASH of the associated data and ciphertext, masked with the first counter block."""
        if len(nonce) != 12:
            raise ValueError("this test cipher takes a 12-byte nonce")
        lengths = (len(aad) * 8).to_bytes(8, "big") + (len(ciphertext) * 8).to_bytes(8, "big")
        digest = 0
        for part in (aad, ciphertext):
            padded = part + bytes(-len(part) % 16)
            for index in range(0, len(padded), 16):
                block = int.from_bytes(padded[index : index + 16], "big")
                digest = _multiply(digest ^ block, self._hash_key)
        digest = _multiply(digest ^ int.from_bytes(lengths, "big"), self._hash_key)
        mask = _encrypt_block(self._keys, nonce + (1).to_bytes(4, "big"))
        return bytes(a ^ b for a, b in zip(digest.to_bytes(16, "big"), mask, strict=True))

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return the ciphertext of `data` followed by its 16-byte tag."""
        ciphertext = self._ctr(nonce, data)
        return ciphertext + self._tag(nonce, associated_data or b"", ciphertext)

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes | None) -> bytes:
        """Return the plaintext of `data`, ciphertext and tag, or raise `InvalidTagError`."""
        if len(data) < 16:
            raise InvalidTagError("shorter than the tag")
        ciphertext, tag = data[:-16], data[-16:]
        if self._tag(nonce, associated_data or b"", ciphertext) != tag:
            raise InvalidTagError("the tag does not match")
        return self._ctr(nonce, ciphertext)
