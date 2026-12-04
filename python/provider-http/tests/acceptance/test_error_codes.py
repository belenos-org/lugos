# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/error-codes.test.ts
"""FR-RES6 to FR-RES11: the codes a provider failure gets, on the three wire formats.

Over hand-written cassettes (test/cassettes/chat-errors/ by hand, messages-errors/ and
responses-errors/ by the cassette writers).
"""

from dataclasses import dataclass, field
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    RunFailed,
    SystemMessage,
    TextPart,
    UserMessage,
    define_agent,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, fixed_clock, sequential_ids

from ..support.cassettes import BASE_URL, Recording, cassettes, collect, error_of

CHAT_MODEL = "mistral-small-3.2-24b-instruct-2506"
Format = Literal["chat", "messages", "responses"]


async def no_wait(_ms: float, _signal: AbortSignal) -> None:
    """Return at once."""


def over(
    format: Format, name: str, *, max_retries: int = 2, keys: list[str] | None = None
) -> tuple[ModelPort, Recording]:
    """Return the model of `format` over the cassettes `name`, and its recording transport."""
    transport = cassettes(name)

    def api_key(_signal: AbortSignal) -> str:
        if keys is None:
            return "test-key"
        return keys.pop(0) if keys else "none"

    provider = http_provider(
        base_url=BASE_URL,
        api_key=api_key,
        transport=transport,
        sleep=no_wait,
        random=lambda: 0,
        max_retries=max_retries,
    )
    if format == "chat":
        return provider.chat(CHAT_MODEL), transport
    if format == "messages":
        return provider.messages("m", max_tokens=512), transport
    return provider.responses("m"), transport


def request_for(format: Format) -> ModelRequest:
    """Return the request each cassette holds: with the system text, except on the Messages API."""
    user = UserMessage(content=(TextPart(text="Say hello."),))
    if format == "messages":
        return ModelRequest(messages=(user,))
    return ModelRequest(messages=(SystemMessage(content="You are terse."), user))


@dataclass(frozen=True, slots=True, kw_only=True)
class Call:
    """One streamed model call: its parts, its last error and the requests sent."""

    parts: list[ModelStreamPart] = field(default_factory=list[ModelStreamPart])
    error: ProviderError | None = None
    requests: int = 0


async def call(
    format: Format, name: str, *, max_retries: int = 2, keys: list[str] | None = None
) -> Call:
    """Stream one model call over the cassettes `name`."""
    model, transport = over(format, name, max_retries=max_retries, keys=keys)
    parts = await collect(model.stream(request_for(format), AbortController().signal))
    last = parts[-1] if parts else None
    error = None
    if last is not None and not isinstance(last, FinishPart):
        found = error_of(last)
        error = found if isinstance(found, ProviderError) else None
    return Call(parts=parts, error=error, requests=len(transport.sent))


async def run_over(format: Format, name: str) -> AgentEvent:
    """Run an agent over the cassettes `name`; return its last event."""
    agent = define_agent(
        name="a",
        instructions=None if format == "messages" else "You are terse.",
        model=over(format, name, max_retries=0)[0],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0),
        ids=sequential_ids(),
    )
    return [event async for event in agent.run("Say hello.")][-1]


def coded(error: ProviderError | None) -> tuple[object, ...]:
    """Return an error's code, retryable flag, status and provider code."""
    assert error is not None
    return (error.code, error.retryable, error.status, error.provider_code)


def finish_of(result: Call) -> FinishReason:
    """Return the finish reason of a model call's last part."""
    last = result.parts[-1]
    assert isinstance(last, FinishPart), last
    return last.finish_reason


class ErrorCodesTest(OfflineAsyncTestCase):
    """provider error codes."""

    async def test_context_overflow(self) -> None:
        """FR-RES6: given a Chat Completions 400 with code context_length_exceeded, a Messages 400
        invalid_request_error whose message is prompt is too long, and an Open Responses 400
        invalid_request with no code, when each model call is made, then the first two error parts
        carry a ProviderError coded context_overflow, not retryable, with the raw status and
        provider code, after one request each, and the third stays provider_error
        """
        chat = await call("chat", "chat-errors/context-overflow")
        self.assertEqual(
            coded(chat.error), ("context_overflow", False, 400, "context_length_exceeded")
        )
        self.assertEqual(chat.requests, 1)

        messages = await call("messages", "messages-errors/context-overflow")
        self.assertEqual(
            coded(messages.error), ("context_overflow", False, 400, "invalid_request_error")
        )
        self.assertEqual(messages.requests, 1)

        responses = await call("responses", "responses-errors/invalid-request")
        self.assertEqual(coded(responses.error), ("provider_error", False, 400, "invalid_request"))

    async def test_rate_limited(self) -> None:
        """FR-RES7: given 429s coded rate_limit_exceeded (Chat Completions), rate_limit_error
        (Messages) and too_many_requests (Open Responses), and the cassette retry-429, when each
        model call is made with maxRetries 0, then retry-429 with maxRetries 1, then each
        ProviderError is coded rate_limited and retryable, and retry-429 is retried once and ends
        in its 200 reply
        """
        cases: list[tuple[Format, str]] = [
            ("chat", "chat-errors/rate-limited"),
            ("messages", "messages-errors/rate-limited"),
            ("responses", "responses-errors/too-many-requests"),
        ]
        for format, name in cases:
            with self.subTest(name):
                result = await call(format, name, max_retries=0)
                self.assertEqual(coded(result.error)[:3], ("rate_limited", True, 429))
                self.assertEqual(result.requests, 1)
        retried = await call("chat", "retry-429", max_retries=1)
        self.assertEqual(retried.requests, 2)
        self.assertEqual(finish_of(retried).unified, "stop")

    async def test_quota_exceeded(self) -> None:
        """FR-RES8: given 429s coded insufficient_quota and monthly_spend_limit_exceeded (Chat
        Completions) and a Messages rate_limit_error whose details.error_code is
        enforced_spend_limit_reached, when each model call is made with maxRetries 2, then each
        ProviderError is coded quota_exceeded and not retryable, after exactly one request
        """
        cases: list[tuple[Format, str]] = [
            ("chat", "chat-errors/insufficient-quota"),
            ("chat", "chat-errors/monthly-spend-limit"),
            ("messages", "messages-errors/spend-limit"),
        ]
        for format, name in cases:
            with self.subTest(name):
                result = await call(format, name, max_retries=2)
                self.assertEqual(coded(result.error)[:3], ("quota_exceeded", False, 429))
                self.assertEqual(result.requests, 1)

    async def test_overloaded(self) -> None:
        """FR-RES9: given a Messages 529 overloaded_error then a 200, a Messages 200 whose stream
        holds an overloaded_error event, and a Chat Completions 503 coded server_is_overloaded,
        when each model call is made with maxRetries 1, the last with maxRetries 0, then the 529 is
        retried and the reply is the 200, the in-stream error part is coded overloaded and
        retryable after one request, and the 503 is coded overloaded
        """
        retried = await call("messages", "messages-errors/overloaded-then-reply", max_retries=1)
        self.assertEqual(retried.requests, 2)
        self.assertEqual(finish_of(retried), FinishReason(unified="stop", raw="end_turn"))

        in_stream = await call("messages", "messages-errors/overloaded-in-stream", max_retries=1)
        self.assertEqual(coded(in_stream.error)[:3], ("overloaded", True, 200))
        self.assertEqual(in_stream.requests, 1)

        busy = await call("chat", "chat-errors/server-overloaded", max_retries=0)
        self.assertEqual(coded(busy.error), ("overloaded", True, 503, "server_is_overloaded"))

    async def test_should_retry_false(self) -> None:
        """FR-RES10: given a 500 with the header x-should-retry: false, and the cassette
        auth-retry-503, when each model call is made with maxRetries 2, then the 500 gives
        provider_error, not retryable, after one request, and auth-retry-503 is retried as before
        """
        refused = await call("chat", "chat-errors/should-retry-false", max_retries=2)
        self.assertEqual(coded(refused.error)[:3], ("provider_error", False, 500))
        self.assertEqual(refused.requests, 1)

        retried = await call("chat", "auth-retry-503", max_retries=2, keys=["k1", "k2"])
        self.assertEqual(retried.requests, 2)
        self.assertEqual(finish_of(retried).unified, "stop")

    async def test_codes_kept(self) -> None:
        """FR-RES11: given a 401 cassette, unresolvable credentials, the cassette
        messages-stop/refusal, then an agent on each FR-RES6 to FR-RES9 cassette, when each runs,
        then the 401 stays provider_error, credentials stay credentials_unavailable, the refusal
        stays a content-filter finish whose run ends with model_incomplete, and each agent run.error
        carries the new code
        """
        unauthorized = await call("chat", "error-401")
        self.assertEqual(coded(unauthorized.error)[0::2], ("provider_error", 401))

        locked = await call("chat", "error-401", keys=[""])
        self.assertEqual(coded(locked.error)[:2], ("credentials_unavailable", False))
        self.assertEqual(locked.requests, 0)

        refusal = await call("messages", "messages-stop/refusal")
        self.assertEqual(finish_of(refusal), FinishReason(unified="content-filter", raw="refusal"))
        ended = await run_over("messages", "messages-stop/refusal")
        assert isinstance(ended, RunFailed), ended
        self.assertEqual(ended.error.code, "model_incomplete")

        cases: list[tuple[Format, str]] = [
            ("chat", "chat-errors/context-overflow"),
            ("messages", "messages-errors/context-overflow"),
            ("chat", "chat-errors/rate-limited"),
            ("messages", "messages-errors/rate-limited"),
            ("responses", "responses-errors/too-many-requests"),
            ("chat", "chat-errors/insufficient-quota"),
            ("chat", "chat-errors/monthly-spend-limit"),
            ("messages", "messages-errors/spend-limit"),
            ("messages", "messages-errors/overloaded-then-reply"),
            ("messages", "messages-errors/overloaded-in-stream"),
            ("chat", "chat-errors/server-overloaded"),
        ]
        codes: list[str] = []
        for format, name in cases:
            last = await run_over(format, name)
            codes.append(last.error.code or "" if isinstance(last, RunFailed) else "")
        self.assertEqual(
            codes,
            [
                "context_overflow",
                "context_overflow",
                "rate_limited",
                "rate_limited",
                "rate_limited",
                "quota_exceeded",
                "quota_exceeded",
                "quota_exceeded",
                "overloaded",
                "overloaded",
                "overloaded",
            ],
        )
