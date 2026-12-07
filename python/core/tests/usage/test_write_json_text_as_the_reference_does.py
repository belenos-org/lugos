# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Write JSON text as the reference does.

Task: hash, measure or send a value as the same bytes every lugos implementation writes for it.
`json.dumps` writes `1.0` and `1e+16`, and keeps an object's keys in their order; `json_text`
writes what `JSON.stringify` writes: `1`, `10000000000000000`, and the keys that are array indexes
first. Guide: python/core/README.md, "JSON text".
"""

import hashlib

from lugos.core import JsonValue, json_text
from lugos.testing import OfflineTestCase


class WriteJsonTextTest(OfflineTestCase):
    """Write JSON text as the reference does."""

    def test_hash_a_value(self) -> None:
        """given a value holding integral floats and array-index keys, when an application hashes
        its json_text, then the digest is that of the text JSON.stringify writes
        """
        value: JsonValue = {"title": "Café", "price": 12.0, "stock": {"10": 1, "2": 0}}
        text = json_text(value)
        self.assertEqual(text, '{"title":"Café","price":12,"stock":{"2":0,"10":1}}')
        # The digest and byte length of JSON.stringify's text, computed in Bun.
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        self.assertEqual(digest, "58926a4d94339da278e595a55d7c17684b10125958c667971757b192fa311af6")
        self.assertEqual(len(text.encode("utf-8")), 51)
