# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The envelope a sealed value is stored as (ADR 0017, section 7)."""

import json
from typing import Literal, TypedDict

from lugos.core import JsonValue


class Envelope(TypedDict):
    """A sealed value: the key id in clear, the IV and the ciphertext with its tag in base64url."""

    v: Literal[1]
    kid: str
    iv: str
    ct: str


def envelope_of(sealed: JsonValue) -> Envelope | None:
    """Return the envelope `sealed` holds, as an object or as its JSON text; None for any other."""
    value: JsonValue = sealed
    if isinstance(sealed, str):
        try:
            value = json.loads(sealed)
        except (ValueError, RecursionError):
            return None
    if not isinstance(value, dict):
        return None
    v, kid, iv, ct = (value.get(key) for key in ("v", "kid", "iv", "ct"))
    if isinstance(v, bool) or v != 1 or not isinstance(kid, str):
        return None
    if not isinstance(iv, str) or not isinstance(ct, str):
        return None
    return {"v": 1, "kid": kid, "iv": iv, "ct": ct}
