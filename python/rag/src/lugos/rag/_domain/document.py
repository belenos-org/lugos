# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a document's fingerprint covers (ADR 0004, section 3), as the reference's.

The fingerprint covers the document's normalized text, the chunker options and the embedding model
id, and also its metadata, so that a metadata change (a draft published, a published article
withdrawn) reaches the vector port.
"""

import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass

from lugos.core import JsonValue

from .chunker import ChunkOptions
from .json import stringify


@dataclass(frozen=True, slots=True, kw_only=True)
class SourceDocument:
    """A document to index. Its `metadata` is copied to each of its chunks."""

    document_id: str
    text: str
    metadata: Mapping[str, JsonValue] | None = None


def normalize_text(text: str) -> str:
    """Return `text` in NFC, with LF line endings.

    NFC follows the interpreter's Unicode database (divergence D-17 for newer characters).
    """
    return re.sub(r"\r\n?", "\n", unicodedata.normalize("NFC", text))


def _utf16(key: str) -> bytes:
    return key.encode("utf-16-be", "surrogatepass")


def _canonical(value: JsonValue) -> JsonValue:
    """Return `value` with object keys sorted by UTF-16 code units: equal metadata, equal text."""
    if isinstance(value, list):
        return [_canonical(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {key: _canonical(value[key]) for key in sorted(value, key=_utf16)}


def fingerprint_source(document: SourceDocument, chunking: ChunkOptions, model: str) -> str:
    """Return the text whose SHA-256 is the fingerprint of `document`, whose text is normalized."""
    metadata = _canonical(dict(document.metadata or {}))
    return stringify(
        ["lugos.rag.v1", document.text, chunking.size, chunking.overlap, model, metadata]
    )
