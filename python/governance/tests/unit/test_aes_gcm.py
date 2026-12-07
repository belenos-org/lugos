# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The test cipher of `tests/support/aes_gcm.py` against the CAVP excerpt (ADR 0021, section 3).

`conformance/fixtures/governance/aes-256-gcm-cavp.json` holds 40 encryption and 60 decryption
vectors of NIST's `gcmEncryptExtIV256.rsp` and `gcmDecrypt256.rsp` (96-bit IV, 128-bit tag,
non-empty associated data); a decryption vector whose plaintext is null must fail its tag.
"""

import json
from pathlib import Path

from lugos.testing import OfflineTestCase

from ..support.aes_gcm import AesGcm, InvalidTagError

FIXTURE = (
    Path(__file__).resolve().parents[4]
    / "conformance"
    / "fixtures"
    / "governance"
    / "aes-256-gcm-cavp.json"
)


class AesGcmTest(OfflineTestCase):
    """The test-only AES-256-GCM."""

    def test_cavp(self) -> None:
        """FR-PRT13: given the CAVP excerpt, when the Python test cipher runs it, then every vector
        matches, failures included
        """
        vectors = json.loads(FIXTURE.read_text("utf-8"))["vectors"]
        self.assertEqual(len(vectors), 100)
        failing = 0
        for vector in vectors:
            key, iv, aad, ct, tag = (
                bytes.fromhex(vector[field]) for field in ("key", "iv", "aad", "ct", "tag")
            )
            name = f"{vector['file']} {vector['count']} ({vector['ptBits']} bits)"
            cipher = AesGcm(key)
            if vector["file"] == "gcmEncryptExtIV256.rsp":
                plaintext = bytes.fromhex(vector["pt"])
                self.assertEqual(cipher.encrypt(iv, plaintext, aad), ct + tag, name)
                self.assertEqual(cipher.decrypt(iv, ct + tag, aad), plaintext, name)
            elif vector["pt"] is None:
                failing += 1
                with self.assertRaises(InvalidTagError, msg=name):
                    cipher.decrypt(iv, ct + tag, aad)
            else:
                self.assertEqual(cipher.decrypt(iv, ct + tag, aad), bytes.fromhex(vector["pt"]))
        self.assertEqual(failing, 28)

    def test_refusals(self) -> None:
        """A key of another length, a nonce of another length and data shorter than the tag are
        refused.
        """
        with self.assertRaises(ValueError):
            AesGcm(bytes(16))
        with self.assertRaises(ValueError):
            AesGcm(bytes(32)).encrypt(bytes(16), b"x", b"")
        with self.assertRaises(InvalidTagError):
            AesGcm(bytes(32)).decrypt(bytes(12), bytes(15), b"")
