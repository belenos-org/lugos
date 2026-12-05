# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The only module of the package that reaches the platform's crypto: SHA-256 through hashlib."""

import hashlib


def sha256(text: str) -> str:
    """Return the SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
