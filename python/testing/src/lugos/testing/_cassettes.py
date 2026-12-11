# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Record and replay of HTTP exchanges as JSON cassettes (ADR 0002, section 9), as the reference's.

`record_replay` returns an `HttpTransport`; it never patches anything. The cassette files are the
reference's, read in place: request matching is the reference's (method, URL, and the body as
canonical JSON, or a multipart form part by part), and so are the messages.
"""

import hashlib
import json
import re
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, TypeAlias
from urllib.parse import urlsplit

from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    HttpTransport,
    JsonValue,
    LugosError,
)

from ._canonical import canonical


@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteTextField:
    """A text field of a recorded multipart body."""

    name: str
    value: str


@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteFileField:
    """A file of a recorded multipart body, kept as its size and SHA-256 digest, not its bytes.

    The digest is in hexadecimal groups of eight, which the secret scan does not take for a key.
    """

    name: str
    filename: str
    type: str
    size: int
    sha256: str


CassetteFormField: TypeAlias = CassetteTextField | CassetteFileField
"""One part of a recorded multipart body."""


@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteMultipart:
    """A multipart form as its parts in order, without its boundary."""

    multipart: tuple[CassetteFormField, ...]


CassetteBody: TypeAlias = str | CassetteMultipart
"""A recorded request body: text, or a multipart form."""


@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteRequest:
    """The recorded request."""

    method: str
    url: str
    headers: Mapping[str, str]
    body: CassetteBody


@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteResponse:
    """The recorded response, its body as text."""

    status: int
    headers: Mapping[str, str]
    body: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Cassette:
    """One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`."""

    request: CassetteRequest
    response: CassetteResponse


def _field_to_json(field: CassetteFormField) -> dict[str, JsonValue]:
    if isinstance(field, CassetteTextField):
        return {"name": field.name, "value": field.value}
    return {
        "name": field.name,
        "filename": field.filename,
        "type": field.type,
        "size": field.size,
        "sha256": field.sha256,
    }


def _body_to_json(body: CassetteBody) -> JsonValue:
    if isinstance(body, str):
        return body
    return {"multipart": [_field_to_json(field) for field in body.multipart]}


def cassette_to_json(cassette: Cassette) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a cassette."""
    request, response = cassette.request, cassette.response
    return {
        "request": {
            "method": request.method,
            "url": request.url,
            "headers": dict(request.headers),
            "body": _body_to_json(request.body),
        },
        "response": {
            "status": response.status,
            "headers": dict(response.headers),
            "body": response.body,
        },
    }


def _text(value: JsonValue, key: str) -> str | None:
    item = value.get(key) if isinstance(value, dict) else None
    return item if isinstance(item, str) else None


def _field(value: JsonValue) -> CassetteFormField | None:
    name, text = _text(value, "name"), _text(value, "value")
    if name is None:
        return None
    if text is not None:
        return CassetteTextField(name=name, value=text)
    filename, kind, sha256 = _text(value, "filename"), _text(value, "type"), _text(value, "sha256")
    size = value.get("size") if isinstance(value, dict) else None
    if filename is None or kind is None or sha256 is None or type(size) is not int:
        return None
    return CassetteFileField(name=name, filename=filename, type=kind, size=size, sha256=sha256)


def _body(value: JsonValue) -> CassetteBody | None:
    if isinstance(value, str):
        return value
    parts = value.get("multipart") if isinstance(value, dict) else None
    if not isinstance(parts, list):
        return None
    fields = [_field(part) for part in parts]
    valid = tuple(field for field in fields if field is not None)
    return CassetteMultipart(multipart=valid) if len(valid) == len(fields) else None


def _headers(value: JsonValue) -> dict[str, str]:
    items = value.items() if isinstance(value, dict) else ()
    return {name: item for name, item in items if isinstance(item, str)}


def _cassette(value: JsonValue) -> Cassette | None:
    request = value.get("request") if isinstance(value, dict) else None
    response = value.get("response") if isinstance(value, dict) else None
    if not isinstance(request, dict) or not isinstance(response, dict):
        return None
    method, url, body = _text(request, "method"), _text(request, "url"), _body(request.get("body"))
    status, text = response.get("status"), _text(response, "body")
    if method is None or url is None or body is None or text is None or type(status) is not int:
        return None
    return Cassette(
        request=CassetteRequest(
            method=method, url=url, headers=_headers(request.get("headers")), body=body
        ),
        response=CassetteResponse(
            status=status, headers=_headers(response.get("headers")), body=text
        ),
    )


def cassette_from_json(value: JsonValue) -> Cassette:
    """Read a cassette; raise `LugosError` with the code `wire_invalid` if it is not one (D-2)."""
    cassette = _cassette(value)
    if cassette is None:
        raise LugosError("wire_invalid", "cassette: not a cassette")
    return cassette


_REDACTED = "[REDACTED]"
_KEY_LIKE = re.compile(
    r"(?ai)\bBearer\s+[\w.~+/=-]{8,}"
    r"|\bsk-[\w-]{16,}"
    r"|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"
    r"|\b[0-9a-f]{32,}\b"
    r"|(?<![\w+-])(?=[\w+-]*\d)(?=[\w+-]*[a-z])[\w+-]{40,}={0,2}"
)
# A URL's userinfo, and the value of a well-known key parameter of its query, whatever its length;
# the groups a match leaves unmatched are replaced by empty strings.
_URL_SECRET = re.compile(
    r"(?ai)^([a-z][a-z\d+.-]*://)[^/?#]*(@)|([?&](?:key|api_key|api-key|access_token|token)=)[^&#]+"
)
_SECRET_HEADER = re.compile("authorization|api-key|auth-token|cookie", re.IGNORECASE)
_UNREPLAYABLE_HEADER = re.compile("(?i)^(?:content-encoding|content-length|transfer-encoding)$")
_BOUNDARY = re.compile(r'^multipart/form-data\s*;.*\bboundary="?([^";]+)"?', re.IGNORECASE)
_STANDARD_METHODS = {"DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"}


def find_key_like(text: str) -> list[str]:
    """Return the key-like strings in `text`.

    They are bearer tokens, `sk-` keys, UUID-shaped keys, and long hexadecimal or base64 strings.
    """
    return [match.group(0) for match in _KEY_LIKE.finditer(text)]


def _redact(text: str) -> str:
    return _KEY_LIKE.sub(_REDACTED, text)


def _redact_url(url: str) -> str:
    """Return `url` without its userinfo, its key parameters' values and key-like values."""
    return _redact(_URL_SECRET.sub(rf"\1\3{_REDACTED}\2", url))


def _reject(constant: str) -> JsonValue:
    raise ValueError(constant)


def _normalize(body: CassetteBody) -> str:
    """Return the text two bodies match on: canonical JSON, other text as is, a form by parts."""
    if isinstance(body, CassetteMultipart):
        parts = sorted(body.multipart, key=lambda part: part.name)
        return f"multipart {canonical([_field_to_json(part) for part in parts])}"
    try:
        return canonical(json.loads(body, parse_constant=_reject))
    except ValueError:
        return body


def _sha256(content: bytes) -> str:
    digest = hashlib.sha256(content).hexdigest()
    return " ".join(digest[at : at + 8] for at in range(0, len(digest), 8))


def _multipart(content_type: str, body: bytes) -> tuple[CassetteFormField, ...] | None:
    """Return the parts of a multipart/form-data body; None for another body, or a malformed one."""
    boundary = _BOUNDARY.match(content_type)
    if boundary is None:
        return None
    # A leading CRLF lets the first boundary match the same delimiter as the others.
    data = b"\r\n" + body
    delimiter = f"\r\n--{boundary.group(1)}".encode()
    fields: list[CassetteFormField] = []
    at = data.find(delimiter)
    while at != -1:
        start = at + len(delimiter)
        if data[start : start + 2] == b"--":
            return tuple(fields)
        end = data.find(delimiter, start)
        split = data.find(b"\r\n\r\n", start)
        if end == -1 or split == -1 or split > end:
            return None
        head = data[start:split].decode(errors="replace")
        content = data[split + 4 : end]
        name = re.search(r'\bname="([^"]*)"', head, re.IGNORECASE)
        filename = re.search(r'\bfilename="([^"]*)"', head, re.IGNORECASE)
        kind = re.search(r"^content-type:\s*(.*?)\s*$", head, re.IGNORECASE | re.MULTILINE)
        field_name = "" if name is None else name.group(1)
        fields.append(
            CassetteTextField(name=field_name, value=_redact(content.decode(errors="replace")))
            if filename is None
            else CassetteFileField(
                name=field_name,
                filename=_redact(filename.group(1)),
                type="" if kind is None else kind.group(1),
                size=len(content),
                sha256=_sha256(content),
            )
        )
        at = end
    return None


def _recorded_headers(
    headers: Mapping[str, str], skip: re.Pattern[str] | None, secret: frozenset[str]
) -> dict[str, str]:
    result: dict[str, str] = {}
    for name, value in sorted((name.lower(), value) for name, value in headers.items()):
        if skip is not None and skip.match(name):
            continue
        secret_name = _SECRET_HEADER.search(name) is not None or name in secret
        result[name] = _REDACTED if secret_name else _redact(value)
    return result


async def _chunks(body: bytes) -> AsyncIterator[bytes]:
    if body:
        yield body


def _replayed(response: CassetteResponse, body: str) -> HttpResponse:
    return HttpResponse(
        status=response.status, headers=dict(response.headers), body=_chunks(body.encode())
    )


def _load(directory: Path) -> list[Cassette]:
    if not directory.is_dir():
        return []
    cassettes: list[Cassette] = []
    for path in sorted(directory.glob("*.json")):
        cassette = _cassette(json.loads(path.read_text("utf-8")))
        if cassette is None:
            raise RuntimeError(f"recordReplay: {path} is not a cassette")
        cassettes.append(cassette)
    return cassettes


class _RecordReplay:
    def __init__(
        self,
        directory: Path,
        mode: Literal["replay", "record"],
        transport: HttpTransport | None,
        redact_headers: Sequence[str],
    ) -> None:
        self._directory = directory
        self._mode = mode
        self._transport = transport
        self._secret = frozenset(name.lower() for name in redact_headers)
        self._loaded: list[Cassette] | None = None
        self._used: set[int] = set()
        self._count = 0

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        signal.throw_if_aborted()
        method = request.method.upper()
        method = method if method in _STANDARD_METHODS else request.method
        headers = {name.lower(): value for name, value in request.headers.items()}
        url = _redact_url(request.url)
        form = _multipart(headers.get("content-type", ""), request.body)
        body: CassetteBody = (
            CassetteMultipart(multipart=form)
            if form is not None
            else _redact(_normalize(request.body.decode(errors="replace")))
        )
        key = _redact(_normalize(body))

        if self._mode == "replay":
            if self._loaded is None:
                self._loaded = _load(self._directory)
            for index, cassette in enumerate(self._loaded):
                if (
                    index not in self._used
                    and cassette.request.method == method
                    and _redact_url(cassette.request.url) == url
                    and _redact(_normalize(cassette.request.body)) == key
                ):
                    self._used.add(index)
                    return _replayed(cassette.response, cassette.response.body)
            raise RuntimeError(
                f"recordReplay: no cassette in {self._directory} matches {method} {url}"
            )

        if self._transport is None:
            raise LugosError("config_invalid", "recordReplay: record mode needs a transport")
        self._count += 1
        name = f"{self._count:03d}-{method}{urlsplit(request.url).path or '/'}"
        upstream = await self._transport.send(request, signal)
        text = b"".join([chunk async for chunk in upstream.body]).decode(errors="replace")
        cassette = Cassette(
            request=CassetteRequest(
                method=method,
                url=url,
                headers=_recorded_headers(request.headers, None, self._secret),
                body=body,
            ),
            response=CassetteResponse(
                status=upstream.status,
                headers=_recorded_headers(upstream.headers, _UNREPLAYABLE_HEADER, self._secret),
                body=_redact(text),
            ),
        )
        self._directory.mkdir(parents=True, exist_ok=True)
        file = re.sub(r"-$", "", re.sub(r"[^a-z0-9]+", "-", name.lower())) + ".json"
        content = json.dumps(cassette_to_json(cassette), indent=2, ensure_ascii=False)
        (self._directory / file).write_text(f"{content}\n", "utf-8")
        return _replayed(cassette.response, text)


def record_replay(
    dir: str | Path,
    mode: Literal["replay", "record"],
    *,
    transport: HttpTransport | None = None,
    redact_headers: Sequence[str] = (),
) -> HttpTransport:
    """Return an `HttpTransport` backed by the cassettes in `dir`, one JSON file per exchange.

    Replay serves the first unused cassette whose method, URL and normalized body match, and
    raises when none does. A multipart body matches part by part, whatever its boundary, and a
    file part by its name, media type, size and SHA-256 digest; its bytes are never written.
    Record sends through `transport`, which it requires, and writes each exchange with the secret
    headers (`authorization`, `api-key`, token and cookie headers, and `redact_headers`, without
    case) and key-like values redacted, in requests and responses.
    """
    return _RecordReplay(Path(dir), mode, transport, redact_headers)
