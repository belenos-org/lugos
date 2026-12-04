# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Credentials and the caller's body fields: resolved at every attempt, merged in order."""

import asyncio
import inspect
import json
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import TypeAlias, TypeGuard, TypeVar

from lugos.core import AbortSignal, JsonValue, LugosConfigError

from .._mapping.errors import ProviderError
from .._mapping.request import JsonObject, json_text

T = TypeVar("T")

Resolvable: TypeAlias = Callable[[AbortSignal], T | Awaitable[T]]
"""A value the caller supplies on demand, synchronously or not; it receives the request's signal."""

HeadersOption: TypeAlias = Mapping[str, str] | Resolvable[Mapping[str, str]]
"""Headers sent with every request, static or resolved at every attempt."""

BodyOption: TypeAlias = Mapping[str, JsonValue] | Resolvable[Mapping[str, JsonValue]]
"""Fields added to the body of a model call, static or resolved at every attempt."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Credentials:
    """One source of credentials: the provider's own options, or a model's overrides.

    `api_key` returns the key sent as `Authorization: Bearer <key>`; `headers` are applied after it.
    """

    api_key: Resolvable[str] | None = None
    headers: HeadersOption | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelBody:
    """A model call's own body fields, and the fields the caller's body may not set."""

    fields: JsonObject
    reserved: frozenset[str]


def _unavailable(cause: BaseException) -> ProviderError:
    error = ProviderError(
        code="credentials_unavailable",
        status=0,
        message="The credentials could not be resolved: apiKey, headers or body failed",
    )
    error.__cause__ = cause
    return error


def _reserved_error(where: str, field: str) -> LugosConfigError:
    return LugosConfigError(f"{where}: body must not set {field}, which the model sets")


def check_body(where: str, body: object, reserved: frozenset[str]) -> None:
    """Check a body option when its model is built.

    A function is read only at each attempt; an object must not set a reserved field. Raises
    `LugosConfigError`.
    """
    if body is None or callable(body):
        return
    if not is_object(body):
        raise LugosConfigError(f"{where}: body must be an object or a function returning one")
    field = _reserved_in(body, reserved)
    if field is not None:
        raise _reserved_error(where, field)


def is_object(value: object) -> TypeGuard[Mapping[str, object]]:
    """Whether `value` is a mapping, as a JSON object or a set of headers is."""
    return isinstance(value, Mapping)


def _reserved_in(values: Mapping[str, object], reserved: frozenset[str]) -> str | None:
    """Return the first reserved field `values` sets: a name, or `name.sub` for a nested one.

    A field holding a nested reservation must be an object: any other value names that reservation.
    """
    for key, value in values.items():
        if key in reserved:
            return key
        for path in sorted(path for path in reserved if path.startswith(f"{key}.")):
            if not isinstance(value, Mapping) or path[len(key) + 1 :] in value:
                return path
    return None


def _merged(fields: JsonObject, added: JsonObject, reserved: frozenset[str]) -> JsonObject:
    """Return the model's fields, then the caller's; an object both set, reserved inside, merged."""
    body = {**fields, **added}
    for key, value in added.items():
        mine = fields.get(key)
        nested = any(path.startswith(f"{key}.") for path in reserved)
        if nested and isinstance(value, dict) and isinstance(mine, dict):
            body[key] = {**value, **mine}
    return body


async def _raced(source: Callable[[AbortSignal], object], signal: AbortSignal) -> object:
    """Return `source(signal)`, awaited if needed; raise the signal's reason once it fires."""
    value = source(signal)
    if not inspect.isawaitable(value):
        return value
    task = asyncio.ensure_future(value)
    waiter = asyncio.ensure_future(signal.wait())
    try:
        await asyncio.wait([task, waiter], return_when=asyncio.FIRST_COMPLETED)
    finally:
        waiter.cancel()
    if not task.done():
        task.cancel()
    signal.throw_if_aborted()
    return task.result()


async def _resolved(option: object, signal: AbortSignal) -> object:
    return await _raced(option, signal) if callable(option) else option


async def body_for(
    sources: Sequence[BodyOption], body: ModelBody, signal: AbortSignal
) -> bytes | ProviderError | LugosConfigError:
    """Return the JSON text of one attempt's body: the model's fields, then each source's in order.

    A failing source gives `credentials_unavailable`; a reserved field, a `LugosConfigError` naming
    it. Raises the signal's reason, unwrapped, once it fires.
    """
    added: JsonObject = {}
    try:
        for source in sources:
            values = await _resolved(source, signal)
            if not is_object(values):
                raise TypeError("body returned no object")
            added.update(json.loads(json.dumps(dict(values))))
    except Exception as cause:
        signal.throw_if_aborted()
        return _unavailable(cause)
    field = _reserved_in(added, body.reserved)
    if field is not None:
        return _reserved_error("httpProvider", field)
    return json_text(_merged(body.fields, added, body.reserved)).encode()


_TOKEN = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_HTTP_WHITESPACE = " \t\r\n"


def _set(headers: dict[str, str], name: str, value: object) -> None:
    """Set a header as the Fetch standard's `Headers.set` does, or raise `TypeError`.

    The name is a token and the value, trimmed of HTTP whitespace, holds no NUL, CR or LF; the
    error names no value.
    """
    if not isinstance(value, str):
        raise TypeError("a header value is not a string")
    value = value.strip(_HTTP_WHITESPACE)
    if not _TOKEN.fullmatch(name) or any(char in value for char in "\0\r\n"):
        raise TypeError("a header name or value is invalid")
    headers[name.lower()] = value


async def _apply(headers: dict[str, str], source: Credentials, signal: AbortSignal) -> None:
    if source.api_key is not None:
        key = await _raced(source.api_key, signal)
        if not isinstance(key, str) or key == "":
            raise TypeError("apiKey returned no key")
        _set(headers, "authorization", f"Bearer {key}")
    if source.headers is None:
        return
    values = await _resolved(source.headers, signal)
    if not is_object(values):
        raise TypeError("headers returned no headers")
    for name, value in values.items():
        _set(headers, name, value)


async def headers_for(
    sources: Sequence[Credentials], content_type: str, accept: str, signal: AbortSignal
) -> dict[str, str] | ProviderError:
    """Return the headers of one attempt: each source in order, then `content-type` and `accept`.

    A later source wins whatever the case of its names; `content-type` and `accept` stay the
    adapter's. A failing source gives a `credentials_unavailable` ProviderError whose message holds
    no header value. Raises the signal's reason, unwrapped, once it fires while a source is being
    resolved.
    """
    headers: dict[str, str] = {}
    try:
        for source in sources:
            await _apply(headers, source, signal)
    except Exception as cause:
        signal.throw_if_aborted()
        return _unavailable(cause)
    return {**headers, "content-type": content_type, "accept": accept}
