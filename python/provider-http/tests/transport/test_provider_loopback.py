# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A provider over `stdlib_transport()` and a loopback HTTP server (FR-LANG43, T9b part).

The server streams the body of the reference's `chat-text-final-usage` cassette in chunks, one
event per chunk; the expected parts and error codes are those of the reference's FR-P1 and
error-codes tests.
"""

import json

from lugos.core import (
    AbortController,
    FinishPart,
    FinishReason,
    ReportedUsage,
    TextDeltaPart,
)
from lugos.provider_http import ProviderError, http_provider, stdlib_transport
from lugos.testing import OfflineAsyncTestCase

from .. import SUITE_DENIAL
from ..support.cassettes import CASSETTES, collect, error_of, text_request
from ..support.loopback import Loopback

MODEL_ID = "mistral-small-3.2-24b-instruct-2506"


def cassette_events() -> list[bytes]:
    """Return the events of the `chat-text-final-usage` reply, one per chunk."""
    path = next((CASSETTES / "chat-text-final-usage").glob("*.json"))
    body: str = json.loads(path.read_text("utf-8"))["response"]["body"]
    return [f"{event}\n\n".encode() for event in body.split("\n\n") if event]


class ProviderLoopbackTest(OfflineAsyncTestCase):
    """A chat model streams through the standard-library transport."""

    def setUp(self) -> None:
        """Start the loopback server and its nested denial."""
        super().setUp()
        self.suite_attempts = len(SUITE_DENIAL.attempts)
        self.loopback = Loopback()

    def tearDown(self) -> None:
        """Stop the server and restore the nested denial, then check the suite-wide one."""
        self.loopback.stop()
        super().tearDown()

    async def test_provider(self) -> None:
        """FR-LANG43: given stdlib_transport(), a loopback HTTP server started inside the test and
        a nested deny_network instance that allows 127.0.0.1 and the server's port, when a provider
        constructed by the test with the server's base URL streams a chat completion through the
        transport, then the deltas are the reference's for the same body, and 429 and 500 map to
        the reference's error codes
        """
        self.loopback.events = cassette_events()
        provider = http_provider(
            base_url=f"{self.loopback.url}/v1",
            transport=stdlib_transport(),
            api_key=lambda _signal: "test-key",
            max_retries=0,
        )
        parts = await collect(
            provider.chat(MODEL_ID).stream(text_request(), AbortController().signal)
        )

        self.assertEqual(
            parts,
            [
                TextDeltaPart(delta="Hello"),
                TextDeltaPart(delta=", world."),
                FinishPart(
                    finish_reason=FinishReason(unified="stop", raw="stop"),
                    usage=ReportedUsage(input_tokens=12, output_tokens=4),
                ),
            ],
        )
        method, path, headers, body = self.loopback.requests[0]
        self.assertEqual((method, path), ("POST", "/v1/chat/completions"))
        self.assertEqual(headers["authorization"], "Bearer test-key")
        self.assertEqual(json.loads(body)["model"], MODEL_ID)

        for status, code, retryable in ((429, "rate_limited", True), (500, "provider_error", True)):
            with self.subTest(status):
                failing = http_provider(
                    base_url=f"{self.loopback.url}/status/{status}", max_retries=0
                ).chat(MODEL_ID)
                [part] = await collect(failing.stream(text_request(), AbortController().signal))
                error = error_of(part)
                assert isinstance(error, ProviderError)
                self.assertEqual(
                    (error.status, error.code, error.retryable, error.message),
                    (status, code, retryable, "no"),
                )
        self.assertEqual(len(SUITE_DENIAL.attempts), self.suite_attempts)
        self.assertEqual(self.loopback.denial.attempts, ())
