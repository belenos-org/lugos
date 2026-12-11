# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""HTTP to the provider: one POST, retried on network errors, 408, 409, 429 and 5xx.

The request goes through the caller's `HttpTransport` and the waits through its `sleep`, both
injectable as the reference's `fetch` and `sleep` are.
"""

import asyncio
import contextlib
import itertools
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field

from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    HttpTransport,
    JsonValue,
    LugosConfigError,
)

from .._mapping.errors import ProviderError, error_from_response
from .._mapping.retry import retry_delay
from .credentials import BodyOption, Credentials, ModelBody, body_for, headers_for


async def abortable_sleep(ms: float, signal: AbortSignal) -> None:
    """Wait `ms` milliseconds, or raise `signal.reason` as soon as the signal fires."""
    signal.throw_if_aborted()
    waiter = asyncio.ensure_future(signal.wait())
    try:
        await asyncio.wait([waiter], timeout=ms / 1000)
    finally:
        waiter.cancel()
    signal.throw_if_aborted()


@dataclass(frozen=True, slots=True, kw_only=True)
class Transport:
    """The resolved configuration every request uses.

    `base_url` has no query and no trailing slash; `query` is its query (`?…`) or `""`. `sleep`
    waits before a retry and raises the signal's reason on abort; `random` gives the jitter, in
    [0, 1).
    """

    base_url: str
    query: str
    http: HttpTransport
    max_retries: int
    sleep: Callable[[float, AbortSignal], Awaitable[None]]
    random: Callable[[], float]
    credentials: tuple[Credentials, ...] = ()
    """The provider's credentials, then a model's overrides: later sources win."""
    bodies: tuple[BodyOption, ...] = ()
    """The caller's body fields of model calls: the provider's, then a model's."""
    own: Mapping[str, str] = field(default_factory=dict[str, str])
    """Headers of the adapter's own, set after the caller's: a wire format's version."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Failure:
    """A failed post, and whether any request of it was sent."""

    failure: ProviderError | LugosConfigError
    request_sent: bool


async def _attempt(
    transport: Transport, request: HttpRequest, signal: AbortSignal
) -> HttpResponse | tuple[ProviderError, str | None]:
    try:
        response = await transport.http.send(request, signal)
    except Exception as cause:
        signal.throw_if_aborted()
        error = ProviderError(status=0, message=str(cause))
        error.__cause__ = cause
        return error, None
    if 200 <= response.status < 300:
        return response
    status = response.status
    # A 3xx fails the same at every attempt, whatever its body or headers say: never retried, as
    # in the reference (ADR 0026, section 10). No transport of lugos follows it. Its body is
    # closed unread, as the reference cancels it.
    if 300 <= status < 400:
        close = getattr(response.body, "aclose", None)
        if close is not None:
            with contextlib.suppress(Exception):
                await close()
        message = f"Redirect refused: HTTP {status}"
        return ProviderError(status=status, message=message, retryable=False), None
    try:
        text = (await _read(response)).decode(errors="replace")
    except Exception:
        text = ""
    signal.throw_if_aborted()
    headers = {name.lower(): value for name, value in response.headers.items()}
    # The header's `false` makes the failure final; its `true` is ignored.
    final = False if headers.get("x-should-retry", "").strip() == "false" else None
    return error_from_response(status, text, final), headers.get("retry-after")


async def _read(response: HttpResponse) -> bytes:
    return b"".join([chunk async for chunk in response.body])


async def post(
    transport: Transport,
    path: str,
    body: bytes | ModelBody | tuple[str, bytes],
    accept: str,
    signal: AbortSignal,
) -> HttpResponse | Failure:
    """Post a JSON text, a model call's body or a multipart form (content type, bytes).

    The request goes to `base_url + path + query`, accepting `accept`. Return the first 2xx
    response, or the Failure of the last attempt once retries are exhausted or the failure is not
    retryable. Credentials or body fields that cannot be resolved, and a reserved body field, fail
    at once, without a request; both are read at every attempt. Raise `signal.reason`, unwrapped,
    once the signal fires.
    """
    url = f"{transport.base_url}{path}{transport.query}"
    for retries in itertools.count():
        signal.throw_if_aborted()
        content_type, sent = body if isinstance(body, tuple) else ("application/json", body)
        if isinstance(sent, ModelBody):
            sent = await body_for(transport.bodies, sent, signal)
        # Every earlier attempt was sent, so only a failure of the first one leaves nothing sent.
        if not isinstance(sent, bytes):
            return Failure(failure=sent, request_sent=retries > 0)
        headers = await headers_for(transport.credentials, content_type, accept, signal)
        if isinstance(headers, ProviderError):
            return Failure(failure=headers, request_sent=retries > 0)
        headers.update(transport.own)
        request = HttpRequest(url=url, method="POST", headers=headers, body=sent)
        outcome = await _attempt(transport, request, signal)
        if isinstance(outcome, HttpResponse):
            return outcome
        failure, retry_after = outcome
        if not failure.retryable or retries >= transport.max_retries:
            return Failure(failure=failure, request_sent=True)
        await transport.sleep(retry_delay(retries, retry_after, transport.random()), signal)
    raise AssertionError("unreachable")


async def post_for_json(
    transport: Transport, path: str, body: bytes | tuple[str, bytes], signal: AbortSignal
) -> tuple[int, JsonValue]:
    """Post like `post`, then read the 2xx body as JSON; return its status and value.

    Raise the ProviderError of a failure or of a body that is not JSON, and `signal.reason`,
    unwrapped, once the signal fires.
    """
    response = await post(transport, path, body, "application/json", signal)
    if isinstance(response, Failure):
        raise response.failure
    try:
        text = await _read(response)
    except Exception as cause:
        signal.throw_if_aborted()
        raise ProviderError(status=0, message=str(cause)) from cause
    signal.throw_if_aborted()
    try:
        value: JsonValue = json.loads(text)
    except ValueError as cause:
        raise ProviderError(status=response.status, message="Invalid JSON response") from cause
    return response.status, value
