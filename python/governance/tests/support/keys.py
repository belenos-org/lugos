# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Key rings for the encryption tests. Test keys are drawn at run time, never written down."""

import os

from lugos.governance import CurrentKey, EncryptOptions, KeyRing, Scope

from .aes_gcm import AesGcm


def aes() -> bytes:
    """Return a fresh 32-byte AES-256 key."""
    return os.urandom(32)


class Ring:
    """A ring over `keys` whose current key the test moves; it records every call and its scope."""

    def __init__(self, keys: dict[str, bytes], first: str) -> None:
        """Start with `first` as the current key."""
        self.keys = keys
        self.current_id = first
        self.currents: list[Scope | None] = []
        self.by_ids: list[Scope | None] = []

    def use(self, id: str) -> None:
        """Make `id` the current key."""
        self.current_id = id

    def current(self, scope: Scope | None) -> CurrentKey:
        """Return the current key, recording the call's scope."""
        self.currents.append(scope)
        key = self.keys.get(self.current_id)
        if key is None:
            raise KeyError(f"no key {self.current_id}")
        return CurrentKey(id=self.current_id, key=key)

    async def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return the key of `id`, recording the call's scope."""
        self.by_ids.append(scope)
        return self.keys.get(id)


def one_key() -> Ring:
    """Return a ring of one fresh key, `k1`."""
    return Ring({"k1": aes()}, "k1")


def sealing(keys: KeyRing) -> EncryptOptions:
    """Return the options of `encrypted` over `keys` and the test cipher."""
    return EncryptOptions(keys=keys, aead=AesGcm)
