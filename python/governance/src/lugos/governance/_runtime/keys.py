# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The caller's key ring and AEAD factory (ADR 0017, section 7; ADR 0021, section 6).

Keys are read at every operation, never cached, generated or stored by lugos. lugos ships no
cipher: the caller passes an AES-256-GCM factory, such as `cryptography`'s `AESGCM`.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol, TypeAlias

from .._domain.stores import Scope


@dataclass(frozen=True, slots=True, kw_only=True)
class CurrentKey:
    """The key that seals, 32 raw bytes, with its id."""

    id: str
    key: bytes


class KeyRing(Protocol):
    """The caller's keys: either method may be async. Both receive the call's scope.

    `current` gives the AES-256 key that seals, with its id; `by_id` the key that opens a value
    sealed under that id, or None. Choose keys by tenant or by key id, never by record labels.
    """

    def current(self, scope: Scope | None, /) -> CurrentKey | Awaitable[CurrentKey]:
        """Return the key that seals under `scope`, with its id."""
        ...

    def by_id(self, id: str, scope: Scope | None, /) -> bytes | Awaitable[bytes | None] | None:
        """Return the key of `id` under `scope`, or None when there is none."""
        ...


class Aead(Protocol):
    """An AEAD over one key, with the method signatures of `cryptography`'s `AESGCM`."""

    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes, /) -> bytes:
        """Return the ciphertext of `data` followed by its tag."""
        ...

    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes, /) -> bytes:
        """Return the plaintext of `data`, ciphertext and tag; raise if it does not authenticate."""
        ...


AeadFactory: TypeAlias = Callable[[bytes], Aead]
"""Builds the AEAD of one 32-byte key: it must be AES-256-GCM with a 12-byte nonce."""
