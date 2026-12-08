# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The cipher of the encrypting wrappers (ADR 0017, section 7; ADR 0021, section 6).

AES-256-GCM through the caller's AEAD factory, checked once against two CAVP known-answer vectors:
a random 96-bit IV per sealed value, drawn here and never the caller's, and the 128-bit tag, with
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
from .keys import AeadFactory, KeyRing

T = TypeVar("T")

# gcmEncryptExtIV256.rsp (conformance/cavp/), [Keylen = 256] [IVlen = 96] [Taglen = 128]: the
# key, IV, associated data, plaintext, and ciphertext followed by its tag of two vectors with
# different keys and lengths, [PTlen = 128] [AADlen = 128] Count = 0 and [PTlen = 408]
# [AADlen = 160] Count = 0.
_KNOWN_ANSWERS = (
    (
        "92e11dcdaa866f5ce790fd24501f92509aacf4cb8b1339d50c9c1240935dd08b",
        "ac93a1a6145299bde902f21a",
        "1e0889016f67601c8ebea4943bc23ad6",
        "2d71bcfa914e4ac045b2aa60955fad24",
        "8995ae2e6df3dbf96fac7b7137bae67feca5aa77d51d4a0a14d9c51e1da474ab",
    ),
    (
        "24501ad384e473963d476edcfe08205237acfd49b5b8f33857f8114e863fec7f",
        "9ff18563b978ec281b3f2794",
        "adb5ec720ccf9898500028bf34afccbcaca126ef",
        "27f348f9cdc0c5bd5e66b1ccb63ad920ff2219d14e8d631b3872265cf117ee86"
        "757accb158bd9abb3868fdc0d0b074b5f01b2c",
        "eb7cb754c824e8d96f7c6d9b76c7d26fb874ffbf1d65c6f64a698d839b0b06145dae82057ad55994"
        "cf59ad7f67c0fa5e85fab8bc95c532fecc594c36d1550286a7a3f0",
    ),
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


def _flipped(sealed: bytes, index: int) -> bytes:
    """Return `sealed` with the lowest bit of its byte at `index` flipped."""
    return sealed[:index] + bytes([sealed[index] ^ 1]) + sealed[index + 1 :]


def _passes(aead: AeadFactory, vector: tuple[str, ...]) -> bool:
    """Whether a box of `aead` seals and opens `vector`, and refuses it once a bit is flipped.

    The flipped bits are in the first ciphertext byte, the first tag byte and the last tag byte.
    """
    key, iv, aad, plaintext, sealed = (bytes.fromhex(text) for text in vector)
    box = aead(key)
    if box.encrypt(iv, plaintext, aad) != sealed or box.decrypt(iv, sealed, aad) != plaintext:
        return False
    for index in (0, -_TAG_BYTES, -1):
        try:
            box.decrypt(iv, _flipped(sealed, index % len(sealed)), aad)
        except Exception:
            continue
        return False
    return True


def checked_factory(aead: AeadFactory) -> AeadFactory:
    """Return `aead` when it seals and authenticates as AES-256-GCM does.

    For each of two known-answer vectors, with different keys and lengths, it must seal the
    vector, its `decrypt` must open it to its plaintext, and refuse it with one bit flipped in its
    ciphertext, in the first byte of its tag, or in the last. Otherwise raise `LugosConfigError`:
    an AES-128 or ChaCha20 factory would seal `v: 1` envelopes that no other implementation opens,
    a factory that ignores its key or knows only one vector seals nothing others can open, and a
    `decrypt` that skips the tag, or checks only part of it, opens forgeries.
    """
    try:
        matches = all(_passes(aead, vector) for vector in _KNOWN_ANSWERS)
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
