# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""HTTP to the provider: one POST, retried on network errors, 408, 409, 429 and 5xx.

The request goes through the caller's `HttpTransport` and the waits through its `sleep`, both
injectable as the reference's `fetch` and `sleep` are.
"""

import asyncio
import itertools
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass

from lugos.core import AbortSignal, HttpRequest, HttpResponse, HttpTransport

from .._mapping.errors import ProviderError, error_from_response
from .._mapping.retry import retry_delay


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


@dataclass(frozen=True, slots=True, kw_only=True)
class Failure:
    """A failed post, and whether any request of it was sent."""

    failure: ProviderError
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
    try:
        text = b"".join([chunk async for chunk in response.body]).decode(errors="replace")
    except Exception:
        text = ""
    signal.throw_if_aborted()
    headers = {name.lower(): value for name, value in response.headers.items()}
    # The header's `false` makes the failure final; its `true` is ignored.
    final = False if headers.get("x-should-retry", "").strip() == "false" else None
    return error_from_response(response.status, text, final), headers.get("retry-after")


async def post(
    transport: Transport,
    path: str,
    body: bytes,
    headers: Mapping[str, str],
    signal: AbortSignal,
) -> HttpResponse | Failure:
    """Post `body` with `headers` to `base_url + path + query`.

    Return the first 2xx response, or the Failure of the last attempt once retries are exhausted or
    the failure is not retryable. Raise `signal.reason`, unwrapped, once the signal fires.
    """
    request = HttpRequest(
        url=f"{transport.base_url}{path}{transport.query}",
        method="POST",
        headers=headers,
        body=body,
    )
    for retries in itertools.count():
        signal.throw_if_aborted()
        outcome = await _attempt(transport, request, signal)
        if isinstance(outcome, HttpResponse):
            return outcome
        failure, retry_after = outcome
        if not failure.retryable or retries >= transport.max_retries:
            return Failure(failure=failure, request_sent=True)
        await transport.sleep(retry_delay(retries, retry_after, transport.random()), signal)
    raise AssertionError("unreachable")
