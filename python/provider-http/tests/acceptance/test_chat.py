# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/chat.test.ts
"""FR-P1 to FR-P6: chat over hand-written cassettes of the OpenAI-compatible SSE wire format."""

import json
from dataclasses import replace

from lugos.core import (
    AbortController,
    AbortSignal,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonFormat,
    JsonValue,
    LugosConfigError,
    ModelRequest,
    ReportedUsage,
    TextDeltaPart,
    TextPart,
    ToolCall,
    ToolSpec,
    UserMessage,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, deny_network

from ..support.cassettes import (
    BASE_URL,
    CASSETTES,
    Recording,
    body_of,
    cassettes,
    collect,
    error_of,
    text_of,
    text_request,
)

MODEL_ID = "mistral-small-3.2-24b-instruct-2506"
URL = f"{BASE_URL}/chat/completions"


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


class Provider:
    """A chat model over `transport` whose sleep records its delays and returns at once."""

    def __init__(self, transport: Recording | None, max_retries: int = 2) -> None:
        """Build the provider with a fixed key and jitter."""
        self.sleeps: list[float] = []
        self.transport = transport

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            self.sleeps.append(ms)

        self.provider: HttpProvider = http_provider(
            base_url=BASE_URL,
            transport=transport,
            api_key=lambda _signal: "test-key",
            sleep=sleep,
            random=lambda: 0.5,
            max_retries=max_retries,
        )
        self.chat = self.provider.chat(MODEL_ID)


def object_of(key: str) -> dict[str, JsonValue]:
    """Return an object schema with one required string property."""
    return {"type": "object", "properties": {key: {"type": "string"}}, "required": [key]}


class ChatTest(OfflineAsyncTestCase):
    """httpProvider chat."""

    async def test_text_and_usage(self) -> None:
        """FR-P1: given chat SSE cassettes in both usage styles, when they are streamed, then text
        deltas, the last reported usage and the mapped finish reason come out
        """
        for name in ("chat-text-final-usage", "chat-text-inline-usage"):
            with self.subTest(name):
                chat = Provider(cassettes(name)).chat
                parts = await collect(chat.stream(text_request(), signal()))

                self.assertEqual(text_of(parts), "Hello, world.")
                self.assertGreater(sum(isinstance(p, TextDeltaPart) for p in parts), 1)
                self.assertEqual(
                    parts[-1],
                    FinishPart(
                        finish_reason=FinishReason(unified="stop", raw="stop"),
                        usage=ReportedUsage(input_tokens=12, output_tokens=4),
                    ),
                )

    async def test_tool_calls(self) -> None:
        """FR-P2: given tool-call fragments keyed by index for two calls in parallel, when they are
        streamed, then two complete tool-call parts come out with JSON input
        """
        chat = Provider(cassettes("chat-tool-calls")).chat
        request = ModelRequest(
            messages=(UserMessage(content=(TextPart(text="Weather and time in Paris?"),)),),
            tools=(
                ToolSpec(
                    name="get_weather",
                    description="The current weather in a city.",
                    input_schema=object_of("city"),
                ),
                ToolSpec(
                    name="get_time",
                    description="The current time in a time zone.",
                    input_schema=object_of("tz"),
                ),
            ),
        )
        parts = await collect(chat.stream(request, signal()))

        self.assertEqual(
            parts,
            [
                ToolCall(call_id="call_a", name="get_weather", input='{"city":"Paris"}'),
                ToolCall(call_id="call_b", name="get_time", input='{"tz":"CET"}'),
                FinishPart(
                    finish_reason=FinishReason(unified="tool-calls", raw="tool_calls"),
                    usage=ReportedUsage(input_tokens=80, output_tokens=30),
                ),
            ],
        )

    async def test_json_format(self) -> None:
        """FR-P3: given responseFormat json, when a request is sent, then its body contains
        response_format { type: 'json_schema', … } and stream_options.include_usage
        """
        transport = cassettes("chat-json-format")
        chat = Provider(transport).chat
        schema: dict[str, JsonValue] = {
            "type": "object",
            "properties": {"city": {"type": "string"}, "country": {"type": "string"}},
            "required": ["city", "country"],
        }
        request = ModelRequest(
            messages=(UserMessage(content=(TextPart(text="Give a city and its country."),)),),
            response_format=JsonFormat(schema=schema),
            max_output_tokens=64,
            temperature=0,
            seed=7,
        )
        parts = await collect(chat.stream(request, signal()))

        [sent] = transport.sent
        assert isinstance(sent.body, dict)
        self.assertEqual(
            sent.body["response_format"],
            {"type": "json_schema", "json_schema": {"name": "output", "schema": schema}},
        )
        self.assertEqual(sent.body["stream"], True)
        self.assertEqual(sent.body["stream_options"], {"include_usage": True})
        self.assertEqual(text_of(parts), '{"city":"Paris","country":"France"}')

    async def test_retries(self) -> None:
        """FR-P4: given a 429 with Retry-After then a 200, a 503 three times with maxRetries 2, a
        401 and an abort, when the provider calls, then it retries with the injected sleep, gives
        up after 2 retries with a ProviderError, and never retries the 401 or the abort, parsing
        both error envelopes
        """
        # A 429 with Retry-After, then a 200: one retry after the advertised delay.
        first = Provider(cassettes("retry-429"))
        recovered = await collect(first.chat.stream(text_request(), signal()))
        self.assertEqual(len(sent_of(first)), 2)
        self.assertEqual(first.sleeps, [2000])
        self.assertEqual(text_of(recovered), "Hello, world.")
        self.assertIsInstance(recovered[-1], FinishPart)

        # A 503 three times with max_retries 2: three requests, two sleeps, then a ProviderError
        # parsed from the legacy `{"object": "error", …}` envelope.
        second = Provider(cassettes("retry-503"), max_retries=2)
        failed = await collect(second.chat.stream(text_request(), signal()))
        self.assertEqual(len(sent_of(second)), 3)
        self.assertEqual(len(second.sleeps), 2)
        self.assertEqual(len(failed), 1)
        legacy = error_of(failed[0])
        assert isinstance(legacy, ProviderError)
        self.assertEqual(
            (legacy.status, legacy.code, legacy.provider_code, legacy.retryable, legacy.message),
            (503, "provider_error", "service_unavailable", True, "The model is overloaded."),
        )

        # A 401: no retry, and a ProviderError parsed from the `{"error": {…}}` envelope.
        third = Provider(cassettes("error-401"))
        denied = await collect(third.chat.stream(text_request(), signal()))
        self.assertEqual(len(sent_of(third)), 1)
        self.assertEqual(third.sleeps, [])
        rejected = error_of(denied[0])
        assert isinstance(rejected, ProviderError)
        self.assertEqual(
            (rejected.status, rejected.code, rejected.provider_code, rejected.retryable),
            (401, "provider_error", "invalid_api_key", False),
        )
        self.assertEqual(rejected.message, "Incorrect API key provided.")

        # An abort while waiting to retry a 503: no further request, the reason raised.
        waiting = cassettes("retry-503")
        controller = AbortController()
        reason = RuntimeError("stop now")

        async def abort(_ms: float, _signal: AbortSignal) -> None:
            controller.abort(reason)

        fourth = http_provider(
            base_url=BASE_URL, api_key=lambda _signal: "test-key", transport=waiting, sleep=abort
        ).chat(MODEL_ID)
        with self.assertRaises(RuntimeError) as raised:
            await collect(fourth.stream(text_request(), controller.signal))
        self.assertIs(raised.exception, reason)
        self.assertEqual(len(waiting.sent), 1)

        # A signal aborted before the model call: no request at all.
        never = cassettes("chat-text-final-usage")
        aborted = AbortController()
        aborted.abort()
        fifth = Provider(never)
        with self.assertRaises(BaseException) as raised:
            await collect(fifth.chat.stream(text_request(), aborted.signal))
        self.assertIs(raised.exception, aborted.signal.reason)
        self.assertEqual(len(never.sent), 0)

    async def test_configuration(self) -> None:
        """FR-P5: given the provider configuration, when it is constructed and used, then it throws
        without baseURL, reads apiKey() at every request, uses a supplied fetch, otherwise reads
        globalThis.fetch at call time, and performs no I/O at construction
        """
        with self.assertRaises(LugosConfigError):
            http_provider(base_url="", api_key=lambda _signal: "test-key")
        with self.assertRaises(LugosConfigError):
            http_provider(base_url="api.example.invalid/v1")

        # A supplied transport is used, and the key is read once per request.
        reads: list[int] = []

        def api_key(_signal: AbortSignal) -> str:
            reads.append(len(reads) + 1)
            return f"key-{len(reads)}"

        one, two = cassettes("chat-text-final-usage"), cassettes("chat-text-final-usage")
        first = http_provider(base_url=BASE_URL, api_key=api_key, transport=one).chat(MODEL_ID)
        second = http_provider(base_url=BASE_URL, api_key=api_key, transport=two).chat(MODEL_ID)
        self.assertEqual(reads, [])
        await collect(first.stream(text_request(), signal()))
        await collect(second.stream(text_request(), signal()))
        self.assertEqual(len(reads), 2)
        self.assertEqual(
            [sent.authorization for sent in [*one.sent, *two.sent]],
            ["Bearer key-1", "Bearer key-2"],
        )

        # Without a transport, the standard-library one connects at call time only.
        key_reads: list[None] = []

        def counted(_signal: AbortSignal) -> str:
            key_reads.append(None)
            return "test-key"

        lazy = http_provider(base_url=BASE_URL, api_key=counted, max_retries=0).chat(MODEL_ID)
        self.assertEqual(lazy.id, f"openai-compatible:{MODEL_ID}")
        scoped = deny_network()
        try:
            self.assertEqual(scoped.attempts, ())
            self.assertEqual(key_reads, [])
            parts = await collect(lazy.stream(text_request(), signal()))
            self.assertEqual(
                [(attempt.api, attempt.target) for attempt in scoped.attempts],
                [("create_connection", "api.example.invalid:443")],
            )
            self.assertEqual(len(parts), 1)
            self.assertIsInstance(error_of(parts[0]), ProviderError)
        finally:
            scoped.restore()

    async def test_interrupted(self) -> None:
        """FR-P6: given a stream EOF without [DONE] or a finish reason, when the stream is read,
        then finish { unified: 'interrupted' } comes out
        """
        chat = Provider(cassettes("chat-eof-interrupted")).chat
        parts = await collect(chat.stream(text_request(), signal()))

        self.assertEqual(text_of(parts), "Hello, wor")
        self.assertEqual(parts[-1], FinishPart(finish_reason=FinishReason(unified="interrupted")))

    async def test_max_tokens_field(self) -> None:
        """FR-RV3: given httpProvider over recordReplay and hand-written cassettes, a model call
        with maxOutputTokens: 64 and maxTokensField: 'max_completion_tokens', the same with the
        default, and a provider built with maxTokensField: 'max_output', when the model calls run
        and the provider is built, then the first request body holds max_completion_tokens: 64 and
        no max_tokens, the default's holds max_tokens: 64 and no max_completion_tokens, the invalid
        field throws LugosConfigError, and denyNetwork records 0 attempts
        """
        scoped = deny_network()
        try:
            request = replace(text_request(), max_output_tokens=64)
            completion = cassettes("chat-max-completion-tokens")
            chosen = http_provider(
                base_url=BASE_URL,
                api_key=lambda _signal: "test-key",
                transport=completion,
                max_tokens_field="max_completion_tokens",
            ).chat(MODEL_ID)
            chosen_parts = await collect(chosen.stream(request, signal()))
            defaults = cassettes("chat-max-tokens")
            fallback_parts = await collect(Provider(defaults).chat.stream(request, signal()))

            [chosen_body], [default_body] = completion.sent, defaults.sent
            assert isinstance(chosen_body.body, dict) and isinstance(default_body.body, dict)
            self.assertEqual(chosen_body.body.get("max_completion_tokens"), 64)
            self.assertNotIn("max_tokens", chosen_body.body)
            self.assertEqual(default_body.body.get("max_tokens"), 64)
            self.assertNotIn("max_completion_tokens", default_body.body)
            self.assertEqual(
                [text_of(chosen_parts), text_of(fallback_parts)], ["Hello, world.", "Hello, world."]
            )
            with self.assertRaises(LugosConfigError):
                http_provider(base_url=BASE_URL, max_tokens_field=json.loads('"max_output"'))
            self.assertEqual(scoped.attempts, ())
        finally:
            scoped.restore()


def sent_of(provider: Provider) -> list[object]:
    """Return the requests a provider's recording transport sent."""
    assert provider.transport is not None
    return list(provider.transport.sent)


class RecordedReply:
    """Serves the recorded `live/chat-json-schema-strict` reply, a whole `chat.completion` object,
    as the single event of a stream, so that the chunk fold reads its usage.
    """

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer with the recorded body as one event, then `[DONE]`."""
        path = next((CASSETTES / "live" / "chat-json-schema-strict").glob("001-*.json"))
        cassette = json.loads(path.read_text("utf-8"))
        body = f"data: {cassette['response']['body']}\n\ndata: [DONE]\n\n"
        headers = {"content-type": "text/event-stream"}
        return HttpResponse(status=200, headers=headers, body=body_of(body.encode()))


class UsageDetailsTest(OfflineAsyncTestCase):
    """FR-RES3 usage details on Chat Completions."""

    async def test_usage_details(self) -> None:
        """FR-RES3: given a Chat Completions stream whose final chunk reports the cached,
        cache-write and reasoning token details, the cassette chat-text-final-usage, and the
        recorded reply with completion_tokens_details null, when each stream is read, then the
        first finish holds the three detail counts, the second only the totals, and the third no
        reasoningTokens
        """
        detailed = await collect(
            Provider(cassettes("chat-usage-details")).chat.stream(text_request(), signal())
        )
        self.assertEqual(
            detailed[-1],
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="stop"),
                usage=ReportedUsage(
                    input_tokens=20,
                    output_tokens=9,
                    cached_input_tokens=8,
                    cache_write_input_tokens=3,
                    reasoning_tokens=5,
                ),
            ),
        )
        plain = await collect(
            Provider(cassettes("chat-text-final-usage")).chat.stream(text_request(), signal())
        )
        self.assertEqual(
            plain[-1],
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="stop"),
                usage=ReportedUsage(input_tokens=12, output_tokens=4),
            ),
        )
        recorded = http_provider(base_url=BASE_URL, transport=RecordedReply()).chat(MODEL_ID)
        finish = (await collect(recorded.stream(text_request(), signal())))[-1]
        assert isinstance(finish, FinishPart) and finish.usage is not None
        self.assertEqual((finish.usage.input_tokens, finish.usage.output_tokens), (12, 15))
        self.assertIsNone(finish.usage.reasoning_tokens)
