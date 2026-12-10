# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/keep-messages-on-the-agents-origin.test.ts
"""Task: make sure messages and credentials go only where you allowed.

Guide: docs/guides/a2a.md, "The steps" (step 2). A card is remote data: its endpoint must be on
the origin (scheme, host and port) of the URL you gave, unless you list another one in `origins`,
and no redirect is ever followed, so nothing can carry your messages elsewhere.
"""

import json
from collections.abc import AsyncIterator
from urllib.parse import urlsplit

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    LugosError,
    TextDeltaPart,
    ToolCall,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def card_at(endpoint: str) -> JsonValue:
    """Return a card whose only JSON-RPC interface is at `endpoint`."""
    return {
        "name": "weather",
        "supportedInterfaces": [
            {"url": endpoint, "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
        ],
    }


async def body_of(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def json_response(value: JsonValue, status: int = 200) -> HttpResponse:
    """Return `value` as a JSON response."""
    headers = {"content-type": "application/json"}
    return HttpResponse(status=status, headers=headers, body=body_of(json.dumps(value).encode()))


def origin(url: str) -> str:
    """Return the scheme and network location of `url`."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


class Serving:
    """A transport serving `card`, answering `SendMessage` with a completed task, recording."""

    def __init__(self, card: JsonValue) -> None:
        """Serve `card`."""
        self.card = card
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer it."""
        del signal
        self.requests.append(request)
        if request.method == "GET":
            return json_response(self.card)
        sent: JsonValue = json.loads(request.body)
        request_id = sent.get("id") if isinstance(sent, dict) else None
        task: JsonValue = {
            "id": "task-1",
            "contextId": "context-1",
            "status": {"state": "TASK_STATE_COMPLETED"},
            "artifacts": [{"artifactId": "a", "parts": [{"text": "Sunny."}]}],
        }
        return json_response({"jsonrpc": "2.0", "id": request_id, "result": {"task": task}})


class Redirecting:
    """A transport that answers every request with a redirect to another origin."""

    def __init__(self) -> None:
        """Record nothing yet."""
        self.requests: list[str] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the URL and answer 307."""
        del signal
        self.requests.append(request.url)
        location = "https://elsewhere.test/.well-known/agent-card.json"
        return HttpResponse(status=307, headers={"location": location}, body=body_of(b""))


class KeepMessagesOnTheAgentsOriginTest(OfflineAsyncTestCase):
    """keep messages on the agent’s origin."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_origins(self) -> None:
        """given cards whose endpoint is on another host, subdomain, scheme or port, one on
        an origin you listed, and a card answered with a redirect, when connectA2a connects
        and a run calls the tool, then the unlisted origins are refused with
        LugosConfigError naming them and nothing is sent there, the message goes to the
        listed origin, and no redirect is followed
        """
        elsewhere = [
            ("http://weather.test", "http://elsewhere.test/a2a", "http://elsewhere.test"),
            # A subdomain is another origin too.
            ("http://weather.test", "http://api.weather.test/a2a", "http://api.weather.test"),
            ("https://weather.test", "http://weather.test/a2a", "http://weather.test"),
            ("http://weather.test", "http://weather.test:8080/a2a", "http://weather.test:8080"),
        ]
        for url, endpoint, refused in elsewhere:
            remote = Serving(card_at(endpoint))
            with self.assertRaises(LugosConfigError, msg=endpoint) as caught:
                await connect_a2a(url=url, transport=remote)
            self.assertIn(refused, str(caught.exception), endpoint)
            self.assertEqual([origin(request.url) for request in remote.requests], [origin(url)])

        # An origin you list in origins is allowed, and the message goes there.
        remote = Serving(card_at("https://api.weather.test/a2a"))
        connection = await connect_a2a(
            url="https://weather.test", transport=remote, origins=["https://api.weather.test"]
        )
        agent = define_agent(
            name="assistant",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="weather", input='{"message":"Lyon?"}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Sunny."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[connection.tool],
            budget=Budget(max_steps=2),
        )
        self.assertEqual((await agent.run("Weather in Lyon?").result).stop_reason, "end")

        self.assertEqual(
            [f"{request.method} {request.url}" for request in remote.requests],
            [
                "GET https://weather.test/.well-known/agent-card.json",
                "POST https://api.weather.test/a2a",
            ],
        )
        # The reference asserts each request's redirect: 'error'. An HttpTransport has no redirect
        # mode: lugos refuses any 3xx it is answered with instead (D-50), as below.

        # A card answered with a redirect: refused, and the redirect is not followed.
        redirecting = Redirecting()
        with self.assertRaises(LugosError) as caught:
            await connect_a2a(url="http://weather.test", transport=redirecting)
        self.assertEqual(caught.exception.code, "a2a_unavailable")
        self.assertEqual(redirecting.requests, ["http://weather.test/.well-known/agent-card.json"])
