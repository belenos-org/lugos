# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The fingerprint is the reference's, byte for byte, for metadata the fixtures do not hold.

The reference hashes `JSON.stringify(["lugos.rag.v1", text, size, overlap, model, metadata])`,
the metadata's keys sorted by UTF-16 code units at every level. The expected text below is written
by hand from ECMAScript's rules: an object puts the keys that are array indexes first, in
ascending order; numbers are written as `Number::toString` writes them (`1`, `1e+21`, `0` for
`-0`); a lone surrogate is escaped; U+2028 is not.
"""

import hashlib

from lugos.core import AbortController, JsonValue
from lugos.rag import ChunkOptions, SourceDocument, index_documents
from lugos.testing import OfflineAsyncTestCase, hash_embedder, memory_vector_port


class FingerprintTest(OfflineAsyncTestCase):
    """The fingerprint text."""

    async def test_reference_text(self) -> None:
        """FR-LANG31: given metadata with array-index keys, keys outside the BMP, floats, -0, a
        lone surrogate and nested objects, when a document is indexed, then its fingerprint is the
        SHA-256 of the reference's JSON text
        """
        vectors = memory_vector_port()
        metadata: dict[str, JsonValue] = {
            "b": 1.0,
            "10": None,
            "\uff01": -0.0,
            "2": True,
            "\U0001f600": 0.1,
            "a": 1e21,
            "s": "\ud800",
            "z": [{"y": 2.5, "x": "\u2028"}],
        }
        await index_documents(
            embedder=hash_embedder(8),
            vectors=vectors,
            chunking=ChunkOptions(size=60, overlap=10),
            documents=[SourceDocument(document_id="d", text="A\r\ne\u0301", metadata=metadata)],
            signal=AbortController().signal,
        )

        text = (
            '["lugos.rag.v1","A\\n\u00e9",60,10,"hash:8",'
            '{"2":true,"10":null,"a":1e+21,"b":1,"s":"\\ud800","z":[{"x":"\u2028","y":2.5}],'
            '"\U0001f600":0.1,"\uff01":0}]'
        )
        self.assertEqual(
            await vectors.fingerprint("d"), hashlib.sha256(text.encode("utf-8")).hexdigest()
        )

    async def test_large_integers(self) -> None:
        """FR-LANG31: given metadata holding integers past 2**53 and past the double range, when a
        document is indexed, then its fingerprint hashes the reference's text, each integer the
        double it rounds to and the one past the range null
        """
        vectors = memory_vector_port()
        metadata: dict[str, JsonValue] = {
            "i": 2**60,
            "j": 2**53 + 1,
            "k": 10**400,
            "m": -(2**60),
        }
        await index_documents(
            embedder=hash_embedder(8),
            vectors=vectors,
            chunking=ChunkOptions(size=60, overlap=10),
            documents=[SourceDocument(document_id="d", text="x", metadata=metadata)],
            signal=AbortController().signal,
        )

        # Written by JSON.stringify in the reference's runtime (Bun).
        text = (
            '["lugos.rag.v1","x",60,10,"hash:8",{"i":1152921504606847000,"j":9007199254740992,'
            '"k":null,"m":-1152921504606847000}]'
        )
        self.assertEqual(
            await vectors.fingerprint("d"), hashlib.sha256(text.encode("utf-8")).hexdigest()
        )
