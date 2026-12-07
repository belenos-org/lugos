# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""SHA-256, through the standard library's `hashlib` (ADR 0015, NG3; ADR 0021, section 4)."""

import hashlib


def sha256(text: str) -> str:
    """Return the SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
