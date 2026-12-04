# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/endpoints/credentials.test.ts
"""FR-EP2: one recording transport behind providers that authenticate in four ways.

By a header of their own, by a key callback across a retry, by nothing at all, and by a signing
transport that sees the final body, provider data and the caller's `body` fields included.
"""

import hashlib
from dataclasses import replace

from lugos.core import (
    AbortController,
    AbortSignal,
    AssistantMessage,
    FinishPart,
    HttpRequest,
    HttpResponse,
    HttpTransport,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    TextPart,
    UserMessage,
)
from lugos.provider_http import HttpProvider, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.credentials import Endpoint


def sha256(text: str) -> str:
    """Return the hexadecimal SHA-256 digest of `text`."""
    return hashlib.sha256(text.encode()).hexdigest()


class Signing:
    """A transport that signs the body it is given, then passes the request on to `next`."""

    def __init__(self, next: HttpTransport) -> None:
        """Wrap `next`."""
        self.next = next
        self.seen: list[str] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record and sign the body, then send the request on."""
        body = request.body.decode()
        self.seen.append(body)
        headers = {**request.headers, "x-body-sha256": sha256(body)}
        return await self.next.send(replace(request, headers=headers), signal)


def provider(transport: HttpTransport) -> HttpProvider:
    """Return provider `p` over `transport`, whose sleep returns at once."""

    async def sleep(_ms: float, _signal: AbortSignal) -> None:
        pass

    return http_provider(
        base_url="https://h.example.invalid/v1", transport=transport, name="p", sleep=sleep
    )


def request(*messages: UserMessage | AssistantMessage) -> ModelRequest:
    """Return a request holding `messages`."""
    return ModelRequest(messages=messages)


HELLO = request(UserMessage(content=(TextPart(text="Hello?"),)))


async def parts_of(model: ModelPort, req: ModelRequest) -> list[ModelStreamPart]:
    """Return the parts of one model call."""
    return await collect(model.stream(req, AbortController().signal))


class CredentialsTest(OfflineAsyncTestCase):
    """FR-EP2 an endpoint whatever its credentials."""

    async def test_any_credentials(self) -> None:
        """FR-EP2: given a recording fetch and providers with headers { 'api-key': 'k' } and no
        apiKey, with an apiKey callback giving t1 then t2 across a 503 and a retry, with no
        credential, and with a signing fetch, when each makes one model call, then the first
        request has api-key and no authorization, the retry carries Bearer t2, the third has no
        authorization, and the signing fetch sees the body that is sent, provider data and body
        fields included
        """
        endpoint = Endpoint([200, 503])
        keys = ["t1", "t2"]

        async def sleep(_ms: float, _signal: AbortSignal) -> None:
            pass

        base_url = "https://h.example.invalid/v1"
        keyed = http_provider(
            base_url=base_url, transport=endpoint, name="p", sleep=sleep, headers={"api-key": "k"}
        )
        rotating = http_provider(
            base_url=base_url,
            transport=endpoint,
            name="p",
            sleep=sleep,
            api_key=lambda _signal: keys.pop(0) if keys else "none",
        )
        open = provider(endpoint)
        signer = Signing(endpoint)
        signed = provider(signer)

        ends = [
            (await parts_of(keyed.chat("m"), HELLO))[-1],
            (await parts_of(rotating.chat("m"), HELLO))[-1],
            (await parts_of(open.chat("m"), HELLO))[-1],
        ]
        self.assertEqual([isinstance(end, FinishPart) for end in ends], [True, True, True])
        self.assertEqual(len(endpoint.sent), 4)
        first, attempt, retry, third = endpoint.sent
        self.assertEqual(first.headers.get("api-key"), "k")
        self.assertNotIn("authorization", first.headers)
        self.assertEqual(attempt.headers.get("authorization"), "Bearer t1")
        self.assertEqual(retry.headers.get("authorization"), "Bearer t2")
        self.assertNotIn("api-key", retry.headers)
        self.assertNotIn("authorization", third.headers)
        self.assertNotIn("api-key", third.headers)

        # The signing transport: an Open Responses model call that sends provider data back.
        reasoning: dict[str, JsonValue] = {
            "item": {"type": "reasoning", "summary": [], "encrypted_content": "enc-1"},
            "text": False,
            "calls": 0,
        }
        history = request(
            UserMessage(content=(TextPart(text="Weather?"),)),
            AssistantMessage(
                content=(
                    ProviderDataPart(source="open-responses/p", data=reasoning),
                    TextPart(text="Sunny."),
                )
            ),
            UserMessage(content=(TextPart(text="And tomorrow?"),)),
        )
        model = signed.responses("m", body={"safety_identifier": "s-1"})
        self.assertIsInstance((await parts_of(model, history))[-1], FinishPart)

        self.assertEqual(len(endpoint.sent), 5)
        received = endpoint.sent[4]
        self.assertEqual(signer.seen, [received.text])
        self.assertEqual(received.headers.get("x-body-sha256"), sha256(received.text))
        self.assertEqual(
            [received.field(name) for name in ("model", "stream", "safety_identifier")],
            ["m", True, "s-1"],
        )
        items = received.field("input")
        assert isinstance(items, list), items
        self.assertIn({"type": "reasoning", "summary": [], "encrypted_content": "enc-1"}, items)
        self.assertNotIn("authorization", received.headers)
