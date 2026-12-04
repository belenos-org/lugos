# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/branch-on-why-a-model-call-failed.test.ts
"""Branch on why a model call failed.

User task: tell why a model call failed, and act on it. A `ProviderError` says whether the context
overflowed (`context_overflow`), a rate limit was hit (`rate_limited`), a quota or spend limit is
spent (`quota_exceeded`) or the service is overloaded (`overloaded`), with `retryable` telling
whether a later attempt may succeed. Guide: the provider-http README, "Error codes".
"""

from lugos.core import AbortController, AbortSignal, Budget, JsonValue, ModelPort, define_agent
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect, error_of
from ..support.chat import Endpoint, failure, question, scripted

BASE_URL = "https://inference.example.com/v1"
REQUEST = question("Hello?")


async def last_error(model: ModelPort) -> ProviderError:
    """Return the ProviderError of a model call's last part."""
    parts = await collect(model.stream(REQUEST, AbortController().signal))
    error = error_of(parts[-1])
    assert isinstance(error, ProviderError), error
    return error


async def no_wait(_ms: float, _signal: AbortSignal) -> None:
    """Return at once."""


def answering(status: int, message: str, code: str | None = None) -> Endpoint:
    """Return an endpoint giving the same error envelope to every request."""
    error: JsonValue = {"message": message} if code is None else {"message": message, "code": code}
    return scripted(failure(status, {"error": error}))


class BranchOnWhyAModelCallFailedTest(OfflineAsyncTestCase):
    """Branch on why a model call failed."""

    async def test_codes(self) -> None:
        """given a spent quota, a rate limit and an overflowing prompt, when model calls run with
        maxRetries 2, then each error has its own code, only the rate limit is retried, and an agent
        run ends with the same code in run.error
        """
        quota = answering(429, "You exceeded your current quota.", "insufficient_quota")
        spent = await last_error(
            http_provider(base_url=BASE_URL, transport=quota, max_retries=2).chat("m")
        )
        self.assertEqual(
            (spent.code, spent.retryable, spent.status), ("quota_exceeded", False, 429)
        )
        self.assertEqual(len(quota.requests), 1)  # the user must act: retrying would not help

        busy = answering(429, "Slow down.", "rate_limit_exceeded")
        limited = await last_error(
            http_provider(base_url=BASE_URL, transport=busy, max_retries=2, sleep=no_wait).chat("m")
        )
        self.assertEqual((limited.code, limited.retryable), ("rate_limited", True))
        self.assertEqual(len(busy.requests), 3)

        long = answering(400, "Too many tokens.", "context_length_exceeded")
        agent = define_agent(
            name="assistant",
            model=http_provider(base_url=BASE_URL, transport=long).chat("m"),
            budget=Budget(max_steps=2),
        )
        result = await agent.run("Summarise this very long document.").result
        # Branch on the code: here, shorten the history and run again.
        assert result.error is not None
        self.assertEqual(result.error.code, "context_overflow")

    async def test_not_retryable(self) -> None:
        """given a server error sent with x-should-retry: false, and a ProviderError built by an
        application with retryable: false, when they are read, then neither is retryable whatever
        the status
        """
        final = scripted(
            failure(500, {"error": {"message": "Do not retry."}}, {"x-should-retry": "false"})
        )
        error = await last_error(
            http_provider(base_url=BASE_URL, transport=final, max_retries=2).chat("m")
        )
        self.assertEqual(
            (error.code, error.status, error.retryable), ("provider_error", 500, False)
        )
        self.assertEqual(len(final.requests), 1)

        # A model port of the application's own can raise the same error, with its own decision.
        own = ProviderError(code="overloaded", status=529, message="Overloaded", retryable=False)
        self.assertEqual((own.code, own.retryable), ("overloaded", False))
