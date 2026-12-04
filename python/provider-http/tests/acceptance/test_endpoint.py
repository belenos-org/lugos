# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/endpoint.test.ts
"""FR-EP1, FR-ID1, FR-ID2 and FR-PD3's chat and Open Responses halves.

The base URL's query kept, the caller's `body` fields, the reserved fields refused, and each format
sending back only its own provider data. A scripted endpoint answers and keeps each request.
"""

import json
from collections.abc import Mapping

from lugos.core import (
    AbortController,
    AbortSignal,
    AssistantMessage,
    ErrorPart,
    JsonValue,
    LugosConfigError,
    Message,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    TextPart,
    ToolCall,
    ToolMessage,
    ToolResult,
    UserMessage,
)
from lugos.provider_http import HttpProvider, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.credentials import Endpoint

BASE_URL = "https://h.example.invalid/v1"


def provider(
    endpoint: Endpoint,
    *,
    base_url: str = BASE_URL,
    body: Mapping[str, JsonValue] | None = None,
) -> HttpProvider:
    """Return provider `p` over `endpoint`, with a key and a sleep that returns at once."""

    async def sleep(_ms: float, _signal: AbortSignal) -> None:
        pass

    return http_provider(
        base_url=base_url,
        transport=endpoint,
        api_key=lambda _signal: "test-key",
        name="p",
        sleep=sleep,
        body=body,
    )


def request(*messages: Message) -> ModelRequest:
    """Return a request with `messages`, by default one user question."""
    return ModelRequest(messages=messages or (UserMessage(content=(TextPart(text="Hello?"),)),))


async def parts_of(model: ModelPort, req: ModelRequest | None = None) -> list[ModelStreamPart]:
    """Return the parts of one model call."""
    return await collect(model.stream(req or request(), AbortController().signal))


def own_body(_signal: AbortSignal) -> Mapping[str, JsonValue]:
    """Return the model's own body fields."""
    return {"safety_identifier": "h2"}


def no_stream(_signal: AbortSignal) -> Mapping[str, JsonValue]:
    """Return a body that sets a reserved field."""
    return {"stream": False}


class BaseUrlTest(OfflineAsyncTestCase):
    """FR-EP1 a base URL with a query."""

    async def test_query_kept(self) -> None:
        """FR-EP1: given a baseURL with an api-version query, when a chat model call is made, then
        the request URL is the path joined to the base path with the query kept; a baseURL with a
        fragment throws LugosConfigError
        """
        endpoint = Endpoint()
        chat = provider(endpoint, base_url="https://h.example.invalid/x?api-version=2024-10-21")
        await parts_of(chat.chat("m"))
        self.assertEqual(
            [each.url for each in endpoint.sent],
            ["https://h.example.invalid/x/chat/completions?api-version=2024-10-21"],
        )
        for base_url in ("https://h.example.invalid/x#part", "https://h.example.invalid/x/?v=1#"):
            with self.assertRaises(LugosConfigError):
                provider(endpoint, base_url=base_url)


class CallerBodyTest(OfflineAsyncTestCase):
    """FR-ID1 the caller body."""

    async def test_body_fields(self) -> None:
        """FR-ID1: given body { safety_identifier: 'h1', metadata } on the provider and a body
        callback giving safety_identifier 'h2' on the model, when a chat and an Open Responses
        model call are made, then each body holds safety_identifier 'h2' and the metadata beside
        the fields the model sets
        """
        endpoint = Endpoint()
        shared = provider(endpoint, body={"safety_identifier": "h1", "metadata": {"tenant": "t"}})
        await parts_of(shared.chat("m", body=own_body))
        await parts_of(shared.responses("m", body=own_body))
        self.assertEqual(len(endpoint.sent), 2)
        for sent in endpoint.sent:
            self.assertEqual(
                [sent.field(name) for name in ("model", "stream", "safety_identifier", "metadata")],
                ["m", True, "h2", {"tenant": "t"}],
            )
        self.assertIsNotNone(endpoint.sent[0].field("messages"))
        self.assertEqual(endpoint.sent[1].field("store"), False)
        self.assertIsNotNone(endpoint.sent[1].field("input"))


class ReservedFieldsTest(OfflineAsyncTestCase):
    """FR-ID2 reserved fields."""

    async def test_reserved(self) -> None:
        """FR-ID2: given a provider with a static body { model: 'other' }, and a model whose body
        callback returns { stream: false }, when the first is built and the other makes a model
        call, then the first throws LugosConfigError naming model; the call ends with one error
        part carrying a LugosConfigError naming stream, requestSent false, and nothing is sent
        """
        endpoint = Endpoint()
        wrong = provider(endpoint, body={"model": "other"})
        with self.assertRaisesRegex(LugosConfigError, r"\bmodel\b"):
            wrong.chat("m")
        with self.assertRaisesRegex(LugosConfigError, r"\bmodel\b"):
            wrong.responses("m")
        with self.assertRaisesRegex(LugosConfigError, r"\bstore\b"):
            provider(endpoint).responses("m", body={"store": True})

        for model in (
            provider(endpoint).chat("m", body=no_stream),
            provider(endpoint).responses("m", body=no_stream),
        ):
            parts = await parts_of(model)
            self.assertEqual(len(parts), 1)
            [part] = parts
            assert isinstance(part, ErrorPart)
            self.assertIs(part.request_sent, False)
            self.assertIsInstance(part.error, LugosConfigError)
            self.assertRegex(str(part.error), r"\bstream\b")
        self.assertEqual(endpoint.sent, [])


REASONING: dict[str, JsonValue] = {
    "item": {"type": "reasoning", "summary": [], "encrypted_content": "enc-1"},
    "text": False,
    "calls": 0,
}


def reasoning_with(encrypted: str) -> dict[str, JsonValue]:
    """Return the reasoning provider data with another encrypted content."""
    return {
        **REASONING,
        "item": {"type": "reasoning", "summary": [], "encrypted_content": encrypted},
    }


HISTORY = request(
    UserMessage(content=(TextPart(text="Weather?"),)),
    AssistantMessage(
        content=(
            ProviderDataPart(source="open-responses/p", data=REASONING),
            ProviderDataPart(source="messages/p", data={"block": "thinking"}),
            ProviderDataPart(source="other/p", data={"secret": "x"}),
            # Well-formed reasoning items from another endpoint and another format: only their
            # source keeps them out.
            ProviderDataPart(source="open-responses/q", data=reasoning_with("enc-q")),
            ProviderDataPart(source="other/p", data=reasoning_with("enc-other")),
            TextPart(text="Checking."),
            ToolCall(call_id="c1", name="get_weather", input='{"city":"Paris"}'),
        )
    ),
    ToolMessage(
        content=(ToolResult(call_id="c1", name="get_weather", kind="value", output="sunny"),)
    ),
)


class ProviderDataTest(OfflineAsyncTestCase):
    """FR-PD3 provider data goes back only to its own format (chat and Open Responses)."""

    async def test_own_format_only(self) -> None:
        """FR-PD3: given an assistant message with provider data from open-responses/p,
        messages/p and other/p, then text and a tool call, when the chat and Open Responses models
        of provider p build their body, then the Open Responses body holds only the
        open-responses/p item, not the well-formed ones of open-responses/q and other/p, and the
        chat body none; the text and the tool call are in both
        """
        endpoint = Endpoint()
        p = provider(endpoint)
        await parts_of(p.chat("m"), HISTORY)
        await parts_of(p.responses("m"), HISTORY)
        chat, responses = (json.dumps(each.body) for each in endpoint.sent)
        for absent in ("enc-1", "thinking", "secret"):
            self.assertNotIn(absent, chat)
        self.assertIn("Checking.", chat)
        self.assertIn("get_weather", chat)
        self.assertNotIn("thinking", responses)
        self.assertNotIn("secret", responses)
        self.assertEqual(
            endpoint.sent[1].field("input"),
            [
                {
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": "Weather?"}],
                },
                {"type": "reasoning", "summary": [], "encrypted_content": "enc-1"},
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Checking."}],
                },
                {
                    "type": "function_call",
                    "call_id": "c1",
                    "name": "get_weather",
                    "arguments": '{"city":"Paris"}',
                },
                {"type": "function_call_output", "call_id": "c1", "output": "sunny"},
            ],
        )
