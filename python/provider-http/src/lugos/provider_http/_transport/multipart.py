# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A multipart/form-data encoder (ADR 0018, section 6): the standard library has none for requests.

It follows the WHATWG HTML "multipart/form-data encoding algorithm", as the reference's `fetch`
encodes a `FormData`: line breaks in names and text values become CRLF, and `"`, CR and LF in
names and file names are percent-escaped.
"""

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass

_LINE_BREAK = re.compile(r"\r\n|\r|\n")


def _crlf(text: str) -> str:
    return _LINE_BREAK.sub("\r\n", text)


@dataclass(frozen=True, slots=True, kw_only=True)
class FormFile:
    """A file part: its bytes, file name and media type (`application/octet-stream` if empty)."""

    content: bytes
    filename: str
    type: str = ""


def _escape(text: str) -> str:
    return text.replace("\n", "%0A").replace("\r", "%0D").replace('"', "%22")


def multipart_form(fields: Sequence[tuple[str, str | FormFile]]) -> tuple[str, bytes]:
    """Return the content type and the body of a form holding `fields`, in order.

    The boundary is derived from the parts, so the same form always gives the same bytes; it is
    changed until no part holds it.
    """
    parts: list[bytes] = []
    for name, value in fields:
        head = f'Content-Disposition: form-data; name="{_escape(_crlf(name))}"'
        if isinstance(value, FormFile):
            head += f'; filename="{_escape(value.filename)}"\r\n'
            head += f"Content-Type: {value.type or 'application/octet-stream'}"
            parts.append(f"{head}\r\n\r\n".encode() + value.content)
        else:
            parts.append(f"{head}\r\n\r\n{_crlf(value)}".encode())
    digest = hashlib.sha256(b"".join(parts))
    boundary = f"lugos-{digest.hexdigest()[:32]}"
    while any(boundary.encode() in part for part in parts):
        digest.update(b"-")
        boundary = f"lugos-{digest.hexdigest()[:32]}"
    delimiter = f"--{boundary}\r\n".encode()
    body = b"".join(delimiter + part + b"\r\n" for part in parts) + f"--{boundary}--\r\n".encode()
    return f"multipart/form-data; boundary={boundary}", body
