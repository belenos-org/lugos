# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Posting with retries through an `HttpTransport` and a `sleep` (ADR 0018, section 6).

The expected attempts, delays and error fields are those of the reference's tests
`handle-endpoint-failures-and-retries.test.ts` and `error-codes.test.ts`, which T9b ports through a
provider; here they drive the transport layer alone.
"""

import asyncio
import json
import sys
import time
from collections.abc import AsyncIterator, Callable, Mapping

from lugos.core import AbortController, AbortSignal, HttpRequest, HttpResponse
from lugos.provider_http import ProviderError
from lugos.provider_http._transport.http import Failure, Transport, abortable_sleep, post
from lugos.testing import OfflineAsyncTestCase

BASE_URL = "https://inference.example.invalid/v1"
Reply = tuple[int, Mapping[str, str], str] | BaseException


async def chunks(*parts: bytes) -> AsyncIterator[bytes]:
    """Yield each part."""
    for part in parts:
        yield part


def failure(status: int, body: object, headers: Mapping[str, str] | None = None) -> Reply:
    """Return a failed response: `body` as JSON, or as is when it is a string."""
    text = body if isinstance(body, str) else json.dumps(body)
    return (status, {"content-type": "application/json", **(headers or {})}, text)


OK: Reply = (200, {"content-type": "text/event-stream"}, "data: [DONE]\n\n")


class Unread:
    """A body that records whether it was read and whether it was closed."""

    def __init__(self) -> None:
        """Start unread and open."""
        self.read = False
        self.closed = False

    def __aiter__(self) -> "Unread":
        """Iterate the body itself."""
        return self

    async def __anext__(self) -> bytes:
        """Record the read and yield nothing."""
        self.read = True
        raise StopAsyncIteration

    async def aclose(self) -> None:
        """Record the close."""
        self.closed = True


class Scripted:
    """An HttpTransport that answers with its replies in turn, the last one again once spent."""

    def __init__(self, *replies: Reply) -> None:
        """Keep the replies."""
        self.replies = list(replies)
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer with the next reply, or raise it."""
        self.requests.append(request)
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, BaseException):
            raise reply
        status, headers, body = reply
        return HttpResponse(status=status, headers=headers, body=chunks(body.encode()))


def transport(
    endpoint: Scripted,
    *,
    max_retries: int = 2,
    random: Callable[[], float] = lambda: 0.0,
    sleeps: list[float] | None = None,
) -> Transport:
    """Return a transport over `endpoint` whose sleep records its delays and returns at once."""
    waits = [] if sleeps is None else sleeps

    async def sleep(ms: float, _signal: AbortSignal) -> None:
        waits.append(ms)

    return Transport(
        base_url=BASE_URL,
        query="?api-version=1",
        http=endpoint,
        max_retries=max_retries,
        sleep=sleep,
        random=random,
    )


async def send(
    endpoint: Scripted,
    *,
    max_retries: int = 2,
    random: Callable[[], float] = lambda: 0.0,
    sleeps: list[float] | None = None,
) -> HttpResponse | Failure:
    """Post one body through a transport over `endpoint`."""
    over = transport(endpoint, max_retries=max_retries, random=random, sleeps=sleeps)
    return await post(
        over, "/chat/completions", b"{}", "text/event-stream", AbortController().signal
    )


def error_of(outcome: HttpResponse | Failure) -> ProviderError:
    """Return the ProviderError of a failed post."""
    assert isinstance(outcome, Failure), outcome
    assert isinstance(outcome.failure, ProviderError), outcome.failure
    return outcome.failure


class PostTest(OfflineAsyncTestCase):
    """One POST, retried on network errors, 408, 409, 429 and 5xx, with the injected sleep."""

    async def test_request(self) -> None:
        """A post sends the body and headers to the base URL, the path and the query."""
        endpoint = Scripted(OK)
        outcome = await send(endpoint)
        self.assertIsInstance(outcome, HttpResponse)
        [request] = endpoint.requests
        self.assertEqual(
            (request.method, request.url, request.body, dict(request.headers)),
            (
                "POST",
                f"{BASE_URL}/chat/completions?api-version=1",
                b"{}",
                {"content-type": "application/json", "accept": "text/event-stream"},
            ),
        )

    async def test_backoff(self) -> None:
        """Given a server that keeps answering 503, when a post runs with max_retries 2, then it
        makes 3 attempts with an exponential backoff and fails with the last ProviderError; with
        max_retries 6, the backoff doubles from 0.5 s and stops growing at 8 s
        """
        endpoint = Scripted(failure(503, {"error": {"message": "busy", "code": "busy"}}))
        sleeps: list[float] = []
        outcome = await send(endpoint, sleeps=sleeps)
        self.assertEqual(len(endpoint.requests), 3)
        self.assertEqual(sleeps, [500, 1000])
        self.assertIsInstance(outcome, Failure)
        self.assertTrue(isinstance(outcome, Failure) and outcome.request_sent)
        error = error_of(outcome)
        self.assertEqual(
            (error.code, error.status, error.provider_code, error.message, error.retryable),
            ("provider_error", 503, "busy", "busy", True),
        )

        waits: list[float] = []
        down = Scripted(failure(503, {"error": {"message": "busy"}}))
        await send(down, max_retries=6, sleeps=waits)
        self.assertEqual(len(down.requests), 7)
        self.assertEqual(waits, [500, 1000, 2000, 4000, 8000, 8000])

    async def test_retry_after(self) -> None:
        """Given a 429 with Retry-After then a 200, and each other Retry-After form, when the post
        is retried, then it waits what the server asked; seconds up to 60 are honoured, and a date
        or a longer wait falls back to the backoff, less up to 25 % of jitter
        """
        endpoint = Scripted(
            failure(429, {"error": {"message": "slow down"}}, {"retry-after": "2"}), OK
        )
        sleeps: list[float] = []
        outcome = await send(endpoint, sleeps=sleeps)
        self.assertEqual(len(endpoint.requests), 2)
        self.assertEqual(sleeps, [2000])
        self.assertTrue(isinstance(outcome, HttpResponse) and outcome.status == 200)

        waits: list[float] = []
        for retry_after, random in (
            ("0.5", 0.9),
            ("Wed, 21 Oct 2026 07:28:00 GMT", 0.0),
            ("3600", 0.0),
            (None, 1 - sys.float_info.epsilon),
        ):
            headers = {} if retry_after is None else {"Retry-After": retry_after}
            await send(
                Scripted(failure(503, "busy", headers), OK),
                random=lambda drawn=random: drawn,
                sleeps=waits,
            )
        self.assertEqual(waits, [500, 500, 500, 375])

    async def test_retryable_statuses(self) -> None:
        """Given each failing status, when a post runs with max_retries 1, then only 408, 409, 429
        and 5xx are retried, and the error says whether it was worth retrying
        """
        seen: list[tuple[int, int, bool]] = []
        for status in (400, 401, 404, 408, 409, 422, 429, 500, 503):
            endpoint = Scripted(failure(status, {"error": {"message": "no"}}))
            error = error_of(await send(endpoint, max_retries=1))
            seen.append((status, len(endpoint.requests), error.retryable))
        self.assertEqual(
            seen,
            [
                (400, 1, False),
                (401, 1, False),
                (404, 1, False),
                (408, 2, True),
                (409, 2, True),
                (422, 1, False),
                (429, 2, True),
                (500, 2, True),
                (503, 2, True),
            ],
        )

    async def test_error_codes(self) -> None:
        """Given the error envelopes the wire formats send, a legacy envelope, a body that is not
        JSON and x-should-retry: false, when each post fails with max_retries 0, then each
        ProviderError has the reference's code, provider code, message and retryable
        """
        cases: list[tuple[Reply, tuple[str, int, str | None, str, bool]]] = [
            (
                failure(400, {"error": {"message": "too long", "code": "context_length_exceeded"}}),
                ("context_overflow", 400, "context_length_exceeded", "too long", False),
            ),
            (
                failure(
                    400,
                    {
                        "type": "error",
                        "error": {
                            "type": "invalid_request_error",
                            "message": "prompt is too long: 9 tokens",
                        },
                    },
                ),
                (
                    "context_overflow",
                    400,
                    "invalid_request_error",
                    "prompt is too long: 9 tokens",
                    False,
                ),
            ),
            (
                failure(429, {"error": {"message": "wait", "code": "rate_limit_exceeded"}}),
                ("rate_limited", 429, "rate_limit_exceeded", "wait", True),
            ),
            (
                failure(400, {"error": {"message": "slow", "type": "too_many_requests"}}),
                ("rate_limited", 400, "too_many_requests", "slow", True),
            ),
            (
                failure(429, {"error": {"message": "pay", "code": "insufficient_quota"}}),
                ("quota_exceeded", 429, "insufficient_quota", "pay", False),
            ),
            (
                failure(429, {"error": {"message": "cap", "code": "monthly_spend_limit_exceeded"}}),
                ("quota_exceeded", 429, "monthly_spend_limit_exceeded", "cap", False),
            ),
            (
                failure(
                    429,
                    {
                        "error": {
                            "type": "rate_limit_error",
                            "message": "m",
                            "details": {"error_code": "enforced_spend_limit_reached"},
                        }
                    },
                ),
                ("quota_exceeded", 429, "rate_limit_error", "m", False),
            ),
            (
                failure(529, {"error": {"type": "overloaded_error", "message": "full"}}),
                ("overloaded", 529, "overloaded_error", "full", True),
            ),
            (
                failure(503, {"error": {"message": "busy", "code": "server_is_overloaded"}}),
                ("overloaded", 503, "server_is_overloaded", "busy", True),
            ),
            (
                failure(
                    400,
                    {
                        "object": "error",
                        "message": "bad request",
                        "type": "BadRequest",
                        "code": 400,
                    },
                ),
                ("provider_error", 400, "BadRequest", "bad request", False),
            ),
            (
                failure(502, "<html>Bad gateway</html>"),
                ("provider_error", 502, None, "HTTP 502", True),
            ),
            (
                failure(500, {"error": {"message": "x"}}, {"x-should-retry": " false "}),
                ("provider_error", 500, None, "x", False),
            ),
            (
                failure(500, {"error": {"message": "x"}}, {"x-should-retry": "true"}),
                ("provider_error", 500, None, "x", True),
            ),
        ]
        for reply, expected in cases:
            with self.subTest(expected):
                error = error_of(await send(Scripted(reply), max_retries=0))
                self.assertIsInstance(error, ProviderError)
                self.assertEqual(
                    (error.code, error.status, error.provider_code, error.message, error.retryable),
                    expected,
                )

    async def test_redirect_body_unread(self) -> None:
        """Given a transport that answers 302 with a body, when a post runs, then it fails with
        "Redirect refused: HTTP 302" without reading the body, and closes it, as the reference
        cancels it (M21 T16, finding F4)
        """
        body = Unread()

        class Redirecting:
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                return HttpResponse(status=302, headers={"location": "/elsewhere"}, body=body)

        over = Transport(
            base_url=BASE_URL,
            query="",
            http=Redirecting(),
            max_retries=2,
            sleep=abortable_sleep,
            random=lambda: 0.0,
        )
        outcome = await post(
            over, "/chat/completions", b"{}", "text/event-stream", AbortController().signal
        )
        error = error_of(outcome)
        self.assertEqual(
            (error.status, error.message, error.retryable),
            (302, "Redirect refused: HTTP 302", False),
        )
        self.assertEqual((body.read, body.closed), (False, True))

    async def test_network_error(self) -> None:
        """Given a transport that raises, when a post runs with max_retries 1, then the network
        error is retried and the error has status 0, the cause's message and the cause
        """
        cause = ConnectionRefusedError("refused")
        endpoint = Scripted(cause)
        sleeps: list[float] = []
        error = error_of(await send(endpoint, max_retries=1, sleeps=sleeps))
        self.assertEqual(len(endpoint.requests), 2)
        self.assertEqual(sleeps, [500])
        self.assertEqual((error.status, error.message, error.retryable), (0, "refused", True))
        self.assertIs(error.__cause__, cause)

    async def test_abort(self) -> None:
        """Given an abort while the default sleep waits before a retry, and an abort before the
        post, when the post runs, then it raises the signal's reason, unwrapped, at once and
        sends nothing more; the default sleep otherwise waits the delay
        """
        endpoint = Scripted(failure(503, "busy"))
        controller = AbortController()
        over = Transport(
            base_url=BASE_URL,
            query="",
            http=endpoint,
            max_retries=2,
            sleep=abortable_sleep,
            random=lambda: 0.0,
        )
        reason = RuntimeError("stop")
        asyncio.get_running_loop().call_later(0.05, controller.abort, reason)
        started = time.monotonic()
        with self.assertRaises(RuntimeError) as raised:
            await post(over, "/chat/completions", b"{}", "text/event-stream", controller.signal)
        self.assertIs(raised.exception, reason)
        self.assertLess(time.monotonic() - started, 0.4)
        self.assertEqual(len(endpoint.requests), 1)

        with self.assertRaises(RuntimeError):
            await post(over, "/chat/completions", b"{}", "text/event-stream", controller.signal)
        self.assertEqual(len(endpoint.requests), 1)

        started = time.monotonic()
        await abortable_sleep(30, AbortController().signal)
        self.assertGreaterEqual(time.monotonic() - started, 0.025)
