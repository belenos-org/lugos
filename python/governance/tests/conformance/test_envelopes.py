# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The envelope fixture `conformance/fixtures/governance/envelopes.json` (ADR 0021, section 3).

Each sealed case opens with the fixture key at its place. Sealing is checked without an IV seam:
the fixture value is sealed with a random IV, then the test reads that IV from the envelope,
recomputes the ciphertext with the test cipher and compares it, and compares the rest of the
envelope with the fixture's byte for byte. Python keeps the keys of an object in their order, so
the case marked `d9` (D-9, Rust only) is exact here too. The lenient envelopes, which the
reference opens though it never writes them, open; each tampered one fails with its code.
"""

import base64
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Literal

from lugos.core import JsonValue, LugosError, json_text
from lugos.governance import CurrentKey, Scope
from lugos.governance._runtime.cipher import Place, open_sealed, seal
from lugos.testing import OfflineAsyncTestCase

from ..support.aes_gcm import AesGcm

FIXTURE = (
    Path(__file__).resolve().parents[4]
    / "conformance"
    / "fixtures"
    / "governance"
    / "envelopes.json"
)
KINDS: tuple[Literal["run", "approval", "conversation"], ...] = ("run", "approval", "conversation")


class FixtureRing:
    """The fixture's keys; `kid` is the one that seals."""

    def __init__(self, keys: Mapping[str, bytes], kid: str = "k1") -> None:
        """Hold `keys`."""
        self.keys, self.kid = keys, kid

    def current(self, scope: Scope | None) -> CurrentKey:
        """Return the key `kid`."""
        return CurrentKey(id=self.kid, key=self.keys[self.kid])

    def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return the key of `id`, if any."""
        return self.keys.get(id)


def place_of(case: Mapping[str, JsonValue]) -> tuple[Place, Scope | None]:
    """Return a case's place and the scope of its tenant: none for `null`, `""` kept."""
    place = case["place"]
    assert isinstance(place, dict)
    kind, id, field, tenant = place["kind"], place["id"], place["field"], place["tenant"]
    assert isinstance(id, str) and isinstance(field, str)
    scope: Scope | None = None if tenant is None else {"tenant": str(tenant)}
    return Place(next(each for each in KINDS if each == kind), id, field), scope


def unpadded(text: str) -> bytes:
    """Decode unpadded base64url."""
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class EnvelopesTest(OfflineAsyncTestCase):
    """The envelope fixture, replayed with the Python cipher."""

    async def test_envelopes(self) -> None:
        """FR-PRT12: given the envelope fixtures, including an empty-string tenant, non-ASCII kid
        and id, and envelopes the reference opens although padded, spaced or in the standard
        alphabet, when each is opened with the fixture key and each fixture value is sealed and
        its ct recomputed with the envelope's own IV, then opening yields the fixture value, the
        recomputed ct equals the envelope's and the rest of the envelope equals the fixture's byte
        for byte, and each tampered case yields its fixture error code, never plaintext
        """
        fixture = json.loads(FIXTURE.read_text("utf-8"))
        keys = {key["kid"]: bytes.fromhex(key["key"]) for key in fixture["keys"]}
        self.assertEqual(len(fixture["sealed"]), 11)
        for case in fixture["sealed"]:
            name, kid, plaintext = case["name"], case["kid"], case["plaintext"]
            place, scope = place_of(case)
            ring = FixtureRing(keys, kid)
            value = json.loads(plaintext)
            opened = await open_sealed(case["envelope"], ring, AesGcm, scope, place)
            self.assertEqual(json_text(opened), plaintext, name)
            sealed = await seal(value, ring, AesGcm, scope, place)
            iv, ct = sealed["iv"], sealed["ct"]
            assert isinstance(iv, str) and isinstance(ct, str)
            self.assertEqual(len(unpadded(iv)), 12, name)
            aad = case["aad"].encode()
            recomputed = AesGcm(keys[kid]).encrypt(unpadded(iv), plaintext.encode(), aad)
            self.assertEqual(unpadded(ct), recomputed, name)
            self.assertNotIn("=", iv + ct, name)
            written = json.loads(case["envelope"])
            rest = json_text({**sealed, "iv": written["iv"], "ct": written["ct"]})
            self.assertEqual(rest, case["envelope"], name)
            self.assertEqual(case["iv"], unpadded(written["iv"]).hex(), name)

        self.assertEqual(len(fixture["lenient"]), 5)
        for case in fixture["lenient"]:
            place, scope = place_of(case)
            opened = await open_sealed(case["envelope"], FixtureRing(keys), AesGcm, scope, place)
            self.assertEqual(json_text(opened), case["plaintext"], case["name"])

        self.assertEqual(len(fixture["tampered"]), 20)
        for case in fixture["tampered"]:
            place, scope = place_of(case)
            with self.assertRaises(LugosError, msg=case["name"]) as raised:
                await open_sealed(case["envelope"], FixtureRing(keys), AesGcm, scope, place)
            self.assertEqual(raised.exception.code, case["code"], case["name"])
            self.assertIsNone(raised.exception.__cause__)
            self.assertIsNone(raised.exception.__context__)
