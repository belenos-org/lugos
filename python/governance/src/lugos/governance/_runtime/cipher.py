# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The cipher of the encrypting wrappers (ADR 0017, section 7; ADR 0021, section 6).

AES-256-GCM through the caller's AEAD factory, checked once against a CAVP known-answer vector: a
random 96-bit IV per sealed value, drawn here and never the caller's, and the 128-bit tag, with
associated data binding each ciphertext to its key id, store kind, tenant, record and field. The
only file of the package that draws randomness.
"""

import base64
import inspect
import json
import re
import secrets
from collections.abc import Awaitable
from dataclasses import dataclass
from typing import TypeVar

from lugos.core import JsonValue, LugosConfigError, LugosError, json_text

from .._domain.keys import envelope_of, refuse_constant
from .._domain.stores import Scope, StoreKind
from .keys import Aead, AeadFactory, KeyRing

T = TypeVar("T")

# gcmEncryptExtIV256.rsp, [Keylen = 256] [IVlen = 96] [PTlen = 128] [AADlen = 128] [Taglen = 128],
# Count = 0: the key, IV, associated data, plaintext, and ciphertext followed by its tag.
_KNOWN_ANSWER = (
    "92e11dcdaa866f5ce790fd24501f92509aacf4cb8b1339d50c9c1240935dd08b",
    "ac93a1a6145299bde902f21a",
    "1e0889016f67601c8ebea4943bc23ad6",
    "2d71bcfa914e4ac045b2aa60955fad24",
    "8995ae2e6df3dbf96fac7b7137bae67feca5aa77d51d4a0a14d9c51e1da474ab",
)
_SPACE = re.compile("[\t\n\f\r ]")
_ALPHABET = re.compile("[A-Za-z0-9+/]*")
_TAG_BYTES = 16


@dataclass(frozen=True, slots=True)
class Place:
    """Where a sealed value belongs: its store kind, record id and field."""

    kind: StoreKind
    id: str
    field: str


def _refuses(box: Aead, iv: bytes, sealed: bytes, aad: bytes) -> bool:
    """Whether `box` refuses `sealed` once one bit of its tag is flipped."""
    try:
        box.decrypt(iv, sealed[:-1] + bytes([sealed[-1] ^ 1]), aad)
    except Exception:
        return True
    return False


def checked_factory(aead: AeadFactory) -> AeadFactory:
    """Return `aead` when it seals and authenticates as AES-256-GCM does.

    It must seal the known-answer vector, and its `decrypt` must refuse the vector with one bit of
    its tag flipped. Otherwise raise `LugosConfigError`: an AES-128 or ChaCha20 factory would seal
    `v: 1` envelopes that no other implementation opens, and a `decrypt` that skips the tag opens
    forgeries. What `decrypt` returns is not compared: an authenticating decrypt of another cipher
    refuses every envelope, and each refusal is `store_decrypt_failed` (D-45).
    """
    key, iv, aad, plaintext, sealed = (bytes.fromhex(text) for text in _KNOWN_ANSWER)
    try:
        box = aead(key)
        matches = box.encrypt(iv, plaintext, aad) == sealed and _refuses(box, iv, sealed, aad)
    except Exception:
        matches = False
    if not matches:
        raise LugosConfigError("the aead factory must be AES-256-GCM: it fails a CAVP vector")
    return aead


def _checked(key: object) -> bytes:
    """Return `key` when it is 32 bytes, an AES-256 key; else a config error (D-44)."""
    if not isinstance(key, (bytes, bytearray)) or len(key) != 32:
        raise LugosConfigError("a key ring must give 32-byte keys, for AES-256-GCM")
    return bytes(key)


async def _settled(value: T | Awaitable[T]) -> T:
    if inspect.isawaitable(value):
        return await value
    return value


def _associated(kid: str, scope: Scope | None, place: Place) -> bytes:
    """Return the associated data of one AES-GCM operation: the JSON text of the place."""
    tenant = None if scope is None else scope.get("tenant")
    return json_text([1, kid, place.kind, tenant, place.id, place.field]).encode()


def _base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _bytes_of(text: str) -> bytes | None:
    """Return what the reference's `atob` reads once `-` and `_` map to `+` and `/`.

    ASCII whitespace is dropped, and one or two `=` ending a text of a length divisible by 4; None
    where `atob` throws.
    """
    text = _SPACE.sub("", text.replace("-", "+").replace("_", "/"))
    if len(text) % 4 == 0 and text.endswith("="):
        text = text[:-2] if text.endswith("==") else text[:-1]
    if len(text) % 4 == 1 or not _ALPHABET.fullmatch(text):
        return None
    return base64.b64decode(text + "=" * (-len(text) % 4))


async def seal(
    value: JsonValue, keys: KeyRing, aead: AeadFactory, scope: Scope | None, place: Place
) -> dict[str, JsonValue]:
    """Seal the JSON of `value` with the ring's current key for `scope`, bound to `place`.

    An exception of the factory's `encrypt` propagates as it is, as a rejection of
    `crypto.subtle.encrypt` does in the reference.
    """
    current = await _settled(keys.current(scope))
    iv = secrets.token_bytes(12)
    box = aead(_checked(current.key))
    sealed = box.encrypt(iv, json_text(value).encode(), _associated(current.id, scope, place))
    return {"v": 1, "kid": current.id, "iv": _base64url(iv), "ct": _base64url(sealed)}


async def open_sealed(
    sealed: JsonValue, keys: KeyRing, aead: AeadFactory, scope: Scope | None, place: Place
) -> JsonValue:
    """Return the value sealed in `sealed`, an envelope or its JSON text, authenticated at `place`.

    Raises `store_key_unavailable` when the ring has no key for its id, and `store_decrypt_failed`
    for anything that does not open: raised after the `except` block, it carries neither a cause
    nor a context, so no plaintext travels with it (divergence D-45).
    """
    where = f"the sealed {place.field} of {place.kind} record {place.id}"
    envelope = envelope_of(sealed)
    if envelope is None:
        raise LugosError("store_decrypt_failed", f"{where} failed to open")
    kid = envelope["kid"]
    key = await _settled(keys.by_id(kid, scope))
    if key is None:
        raise LugosError("store_key_unavailable", f"no key {kid} opens {where}")
    box = aead(_checked(key))
    opened: list[JsonValue] = []
    try:
        iv, data = _bytes_of(envelope["iv"]), _bytes_of(envelope["ct"])
        if iv is not None and len(iv) == 12 and data is not None and len(data) >= _TAG_BYTES:
            text = box.decrypt(iv, data, _associated(kid, scope, place)).decode(
                "utf-8-sig", errors="replace"
            )
            opened.append(json.loads(text, parse_constant=refuse_constant))
    except Exception:
        opened.clear()
    if not opened:
        raise LugosError("store_decrypt_failed", f"{where} failed to open")
    return opened[0]
