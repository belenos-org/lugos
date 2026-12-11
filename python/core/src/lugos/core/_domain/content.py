# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Content parts and their syntax rules (ADR 0025 §6): lugos checks syntax only.

It never decodes the bytes, sniffs them, caps their size or fetches a URL: limits are the
provider's. The URL rule follows the WHATWG URL parser the reference uses on the cases it meets,
by hand, so that `https:host` reads as the reference reads it (ADR 0026 §3).
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from ipaddress import IPv6Address
from typing import Literal, TypeAlias
from urllib.parse import unquote

from .json import exactly_one, tag

_IMAGE_TYPES = ("image/png", "image/jpeg", "image/gif", "image/webp")
_BASE64 = re.compile(r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")
# A special scheme skips any slashes before its authority, which ends at `/`, `\`, `?` or `#`.
_HTTPS = re.compile(r"https:[/\\]*([^/\\?#]*)", re.IGNORECASE)
_AUTHORITY = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[^:\[\]]+)(?::(\d*))?")
_NAME = re.compile(r"[^\x00-\x20#%/:<>?@\[\\\]^|\x7f]+")
_SPACES = "".join(map(chr, range(33)))


@tag("type", "text")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextPart:
    """A part of a message holding text."""

    text: str


@exactly_one("data", "url")
@tag("type", "image")
@dataclass(frozen=True, slots=True, kw_only=True)
class ImagePart:
    """An image, inline as padded base64 `data` or by an absolute `https:` `url`.

    The provider fetches the URL; lugos never does. It holds exactly one of `data` and `url`.
    Untrusted content, like every user and tool part.
    """

    media_type: Literal["image/png", "image/jpeg", "image/gif", "image/webp"]
    data: str | None = None
    url: str | None = None


@exactly_one("data", "url")
@tag("type", "file")
@dataclass(frozen=True, slots=True, kw_only=True)
class FilePart:
    """A PDF, inline or by URL as an image part is, with an optional `filename`."""

    media_type: Literal["application/pdf"]
    filename: str | None = None
    data: str | None = None
    url: str | None = None


ContentPart: TypeAlias = TextPart | ImagePart | FilePart
"""A part of a user message or of tool content: text, or a media part (an image or a file)."""

RunInput: TypeAlias = str | tuple[ContentPart, ...]
"""What a run starts from: a text, or the parts of its user message."""


def input_parts(input: RunInput) -> tuple[ContentPart, ...]:
    """Return the parts of a user message for a run input: a text is one text part."""
    return (TextPart(text=input),) if isinstance(input, str) else input


def parts_problem(parts: Sequence[object], where: str) -> str | None:
    """Return the first problem of a run input's parts or of tool content, or None.

    It names the part and its rule. Tool content is inline only: a URL there is one the provider
    would fetch for a tool.
    """
    if not parts:
        return f"{where}: a list of parts must not be empty"
    for index, part in enumerate(parts):
        if where == "tool content" and getattr(part, "url", None) is not None:
            return f"tool content is inline only: part {index} holds a url"
        rule = _part_rule(part)
        if rule is not None:
            return f"{where} part {index}: {rule}"
    return None


def _part_rule(part: object) -> str | None:
    if isinstance(part, TextPart):
        return None if _is_text(part.text) else "a text part's text must be a string"
    if isinstance(part, ImagePart) and part.media_type not in _IMAGE_TYPES:
        return (
            "an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, "
            f"not {part.media_type}"
        )
    if isinstance(part, FilePart) and part.media_type != "application/pdf":
        return f"a file's mediaType must be application/pdf, not {part.media_type}"
    if not isinstance(part, (ImagePart, FilePart)):
        return "type must be text, image or file"
    filename = part.filename if isinstance(part, FilePart) else None
    if filename is not None and (not _is_text(filename) or not filename):
        return "filename must not be empty"
    data = part.data
    if (data is None) == (part.url is None):
        return (
            f"a part holds exactly one of data and url, not {'neither' if data is None else 'both'}"
        )
    if data is None:
        return _url_rule(part.url)
    if _is_text(data) and data and _BASE64.fullmatch(data):
        return None
    return "data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix"


def _is_text(value: object) -> bool:
    """Tell whether a field holds a string: a part's fields hold what the caller gave."""
    return isinstance(value, str)


def _url_rule(url: object) -> str | None:
    """Return the problem of a URL, which must be an absolute `https:` URL without userinfo.

    Leading and trailing spaces and controls are left out, tabs and newlines removed, a special
    scheme skips the slashes before its authority, and the host is one `_host` accepts, as the
    WHATWG URL parser reads them.
    """
    text = re.sub(r"[\t\n\r]", "", url.strip(_SPACES)) if isinstance(url, str) else ""
    found = _HTTPS.match(text)
    userinfo, _, address = ("" if found is None else found[1]).rpartition("@")
    authority = _AUTHORITY.fullmatch(address)
    if found is None or authority is None or int(authority[2] or 0) > 65535:
        return "url must be an absolute https: URL"
    if not _host(authority[1]):
        return "url must be an absolute https: URL"
    user, _, password = userinfo.partition(":")
    return "url must hold no user or password" if user or password else None


def _host(host: str) -> bool:
    """Tell whether the WHATWG URL parser reads `host`, without UTS 46 (divergence D-54).

    It is a bracketed IPv6 address, or a name that holds no forbidden character once
    percent-decoded as UTF-8 and no empty `xn--` label, and that is an IPv4 address when its last
    label is a number.
    """
    if host.startswith("["):
        try:
            IPv6Address(host[1:-1])
        except ValueError:
            return False
        return True
    try:
        name = unquote(host, errors="strict")
    except UnicodeDecodeError:
        return False
    labels = name.split(".")
    if not _NAME.fullmatch(name) or "xn--" in (label.lower() for label in labels):
        return False
    parts = labels[:-1] if len(labels) > 1 and not labels[-1] else labels
    if not re.fullmatch("[0-9]+", parts[-1]) and _ipv4_number(parts[-1]) is None:
        return True
    numbers = [number for number in map(_ipv4_number, parts) if number is not None]
    if len(numbers) != len(parts) or len(parts) > 4:
        return False
    return all(number <= 255 for number in numbers[:-1]) and numbers[-1] < 256 ** (5 - len(parts))


def _ipv4_number(part: str) -> int | None:
    """Read an IPv4 address part as WHATWG does: decimal, `0x` hexadecimal or `0` octal."""
    radix, digits = (16, part[2:]) if part[:2].lower() == "0x" else (10, part)
    if radix == 10 and len(part) > 1 and part.startswith("0"):
        radix, digits = 8, part[1:]
    if not part or not all(digit in "0123456789abcdef"[:radix] for digit in digits.lower()):
        return None
    return int(digits or "0", radix)
