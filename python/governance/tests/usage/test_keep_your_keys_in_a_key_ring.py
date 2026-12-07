# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts
"""Keep your keys in a key ring.

Task: hold the keys that seal stored content in your own key ring, one key per tenant, read at
every operation. A Python key is 32 raw bytes, the AES-256 key your vault or KMS gives (divergence
D-44); lugos never generates, caches or stores one.
"""

import os
from typing import Literal, get_type_hints

from lugos.governance import CurrentKey, Envelope, KeyRing, Scope
from lugos.testing import OfflineAsyncTestCase


class TenantKeys:
    """One key per tenant, `<tenant>-1`; the unscoped calls use tenant A's."""

    def __init__(self, keys: dict[str, bytes]) -> None:
        """Hold `keys` by id."""
        self.keys = keys

    def current(self, scope: Scope | None) -> CurrentKey:
        """Return the tenant's key. Choose by tenant or key id, never by record labels."""
        id = f"{(scope or {}).get('tenant', 'A')}-1"
        key = self.keys.get(id)
        if key is None:
            raise KeyError(f"no key for {id}")
        return CurrentKey(id=id, key=key)

    async def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return the key of `id`; deleting a tenant's key makes its sealed records unreadable."""
        return self.keys.get(id)


class KeepYourKeysInAKeyRingTest(OfflineAsyncTestCase):
    """Keep your keys in a key ring."""

    async def test_ring(self) -> None:
        """given one AES-GCM 256-bit key per tenant, when the ring is asked for the current key and
        a key by id, then it answers from the scope and the key id only
        """
        keys = {"A-1": os.urandom(32), "B-1": os.urandom(32)}
        ring: KeyRing = TenantKeys(keys)

        current = ring.current({"tenant": "B"})
        assert isinstance(current, CurrentKey)
        self.assertEqual(current.id, "B-1")
        self.assertEqual(await TenantKeys(keys).by_id("A-1", None), keys["A-1"])
        self.assertIsNone(await TenantKeys(keys).by_id("C-1", {"tenant": "C"}))

        # A sealed value is stored as an envelope: the key id in clear, the IV and the ciphertext.
        self.assertEqual(
            get_type_hints(Envelope), {"v": Literal[1], "kid": str, "iv": str, "ct": str}
        )
