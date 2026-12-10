# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/connect-to-a-remote-agent.test.ts
"""Connect to a remote A2A agent and get one tool for it.

Guide: docs/guides/a2a.md, "The steps" (steps 2 and 3). `connect_a2a` reads the agent's card
once, at `<url>/.well-known/agent-card.json`, and returns an `A2aConnection` holding the tool and
the card. The remote agent here is a transport answering requests in process; an application
passes its own `HttpTransport` and the agent's real URL.
"""

import json
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass

import lugos.a2a
from lugos.a2a import A2aCardInfo, A2aConnection, A2aEndpoint, A2aSkill, connect_a2a
from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    HttpTransport,
    JsonValue,
    LugosConfigError,
    LugosError,
    Tool,
)
from lugos.testing import OfflineAsyncTestCase

# The card a remote agent publishes. Its name is free text, so the tool needs a name of its own.
WEATHER_CARD: dict[str, JsonValue] = {
    "name": "Weather Agent",
    "description": "Answers questions about the weather.",
    "version": "1.2.0",
    "supportedInterfaces": [
        {"url": "http://agent.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"},
    ],
    "skills": [
        {"id": "forecast", "name": "Forecast", "description": "Gives the forecast for a city."},
        {"id": "alerts", "name": "Alerts", "description": "Lists the weather alerts of a region."},
    ],
}


async def body_of(text: str) -> AsyncIterator[bytes]:
    """Stream `text` as one chunk."""
    yield text.encode()


@dataclass(frozen=True, slots=True, kw_only=True)
class Received:
    """One request as the remote agent received it."""

    method: str
    url: str
    headers: Mapping[str, str]

    def header(self, name: str) -> str | None:
        """Return the header `name`, compared without case."""
        return next((v for k, v in self.headers.items() if k.lower() == name.lower()), None)


class Serving:
    """A transport that serves `card` at any GET and records each request it received."""

    def __init__(self, card: JsonValue) -> None:
        """Serve `card`."""
        self.card = card
        self.received: list[Received] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer it with the card."""
        del signal
        self.received.append(
            Received(method=request.method, url=request.url, headers=request.headers)
        )
        headers = {"content-type": "application/json"}
        return HttpResponse(status=200, headers=headers, body=body_of(json.dumps(self.card)))


class Answering:
    """A transport that answers every request with `status` and `text`."""

    def __init__(self, status: int, text: str) -> None:
        """Answer with `status` and `text`."""
        self.status = status
        self.text = text

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer the request."""
        del request, signal
        return HttpResponse(status=self.status, headers={}, body=body_of(self.text))


class Failing:
    """A transport whose every request fails, as an unreachable host does."""

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Fail."""
        del request, signal
        raise OSError("getaddrinfo ENOTFOUND agent.test")


class ConnectToARemoteAgentTest(OfflineAsyncTestCase):
    """connect to a remote agent."""

    async def test_connect(self) -> None:
        """FR-A2A1: given a server with a two-skill card and one under a path, when
        connectA2a connects with a name, without, with a.b, and to the second without, then
        the first gives an external tool from its card after one GET with headers, bad names
        reject, and the second’s tool has the card’s name
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        remote = Serving(WEATHER_CARD)
        reads = [0]

        # Credentials: read at each request, the card's included.
        def headers() -> dict[str, str]:
            reads[0] += 1
            return {"Authorization": "Bearer test-token", "X-Tenant-Hint": "blue"}

        connection: A2aConnection = await connect_a2a(
            url="http://agent.test", transport=remote, headers=headers, name="weather"
        )

        tool: Tool[JsonValue] = connection.tool
        self.assertEqual(tool.name, "weather")
        self.assertEqual(
            tool.description,
            "\n".join(
                [
                    "Answers questions about the weather.",
                    "Skills:",
                    "- Forecast: Gives the forecast for a city.",
                    "- Alerts: Lists the weather alerts of a region.",
                ]
            ),
        )
        # The model sends one string and nothing else; A2A skills have no input schema of their
        # own.
        self.assertEqual(
            tool.input_schema,
            {
                "type": "object",
                "properties": {
                    "message": {
                        "type": "string",
                        "description": "The message to send to the remote agent",
                    },
                },
                "required": ["message"],
                "additionalProperties": False,
            },
        )
        # A2A declares no effect: the tool is external, the strictest effect, and not idempotent.
        self.assertEqual(tool.effect, "external")
        self.assertFalse(tool.idempotent)
        # The remote agent checks the message itself: there is no validate.
        self.assertIsNone(tool.validate)
        transport: HttpTransport = remote  # any HttpTransport the application builds
        self.assertIs(transport, remote)

        card: A2aCardInfo = connection.card
        self.assertEqual(
            card,
            A2aCardInfo(
                name="Weather Agent",
                description="Answers questions about the weather.",
                version="1.2.0",
                endpoint=A2aEndpoint(url="http://agent.test/a2a", protocol_version="1.0"),
                skills=(
                    A2aSkill(name="Forecast", description="Gives the forecast for a city."),
                    A2aSkill(name="Alerts", description="Lists the weather alerts of a region."),
                ),
            ),
        )

        # One request: the card, with your headers and the A2A version; the callback read once.
        self.assertEqual(
            [f"{each.method} {each.url}" for each in remote.received],
            ["GET http://agent.test/.well-known/agent-card.json"],
        )
        [card_request] = remote.received
        self.assertEqual(card_request.header("Authorization"), "Bearer test-token")
        self.assertEqual(card_request.header("X-Tenant-Hint"), "blue")
        self.assertEqual(card_request.header("A2A-Version"), "1.0")
        self.assertEqual(reads[0], 1)

        # A free-text card name needs the name option; lugos never rewrites a name.
        with self.assertRaises(LugosConfigError) as unnamed:
            await connect_a2a(url="http://agent.test", transport=remote)
        self.assertIn("Weather Agent", str(unnamed.exception))
        with self.assertRaises(LugosConfigError) as dotted:
            await connect_a2a(url="http://agent.test", transport=remote, name="a.b")
        self.assertIn("a.b", str(dotted.exception))

        # An agent under a path, whose card name is a valid tool name: no name option needed.
        pathed_card: dict[str, JsonValue] = {
            **WEATHER_CARD,
            "name": "weather_agent",
            "supportedInterfaces": [
                {
                    "url": "http://agent.test/agents/weather/a2a",
                    "protocolBinding": "JSONRPC",
                    "protocolVersion": "1.0",
                },
            ],
        }
        pathed = Serving(pathed_card)
        # No trailing slash: the card is still read under it.
        second = await connect_a2a(url="http://agent.test/agents/weather", transport=pathed)
        self.assertEqual(
            [each.url for each in pathed.received],
            ["http://agent.test/agents/weather/.well-known/agent-card.json"],
        )
        self.assertEqual(second.tool.name, "weather_agent")

    async def test_interfaces(self) -> None:
        """given a card with several interfaces, no description, a skill with an empty name
        and one without a description, when connectA2a connects with a URL object, then the
        first JSON-RPC 1.0 interface is selected, the empty-named skill is skipped, and the
        other is listed by name alone
        """
        remote = Serving(
            {
                "name": "weather",
                "supportedInterfaces": [
                    {
                        "url": "http://agent.test/rest",
                        "protocolBinding": "HTTP+JSON",
                        "protocolVersion": "1.0",
                    },
                    {
                        "url": "http://agent.test/a2a",
                        "protocolBinding": "JSONRPC",
                        "protocolVersion": "1.0.1",  # a patch version of A2A 1.0 is accepted
                        "tenant": "team-blue",
                    },
                    {
                        "url": "http://agent.test/a2a-backup",
                        "protocolBinding": "JSONRPC",
                        "protocolVersion": "1.0",
                    },
                ],
                "skills": [
                    {
                        "id": "forecast",
                        "name": "Forecast",
                        "description": "Gives the forecast for a city.",
                    },
                    {"id": "hidden", "name": "", "description": "A skill the model never sees."},
                    {"id": "alerts", "name": "Alerts"},
                ],
            }
        )
        # Python takes the URL as a string: there is no URL object to pass.
        connection = await connect_a2a(url="http://agent.test", transport=remote)
        self.assertEqual(
            connection.card.endpoint,
            A2aEndpoint(url="http://agent.test/a2a", protocol_version="1.0.1", tenant="team-blue"),
        )
        self.assertEqual(
            connection.card.skills,
            (
                A2aSkill(name="Forecast", description="Gives the forecast for a city."),
                A2aSkill(name="Alerts"),
            ),
        )
        self.assertEqual(
            connection.tool.description,
            "\n".join(["Skills:", "- Forecast: Gives the forecast for a city.", "- Alerts"]),
        )

    async def test_unavailable(self) -> None:
        """given a card that cannot be read or offers no JSON-RPC interface at A2A 1.0, when
        connectA2a connects, then it rejects with LugosError code a2a_unavailable
        """

        def with_interface(entry: JsonValue) -> JsonValue:
            return {"name": "weather", "supportedInterfaces": [entry]}

        unusable: dict[str, HttpTransport] = {
            "a 404": Answering(404, "Not Found"),
            "a transport that fails": Failing(),
            "an HTTP+JSON interface only": Serving(
                with_interface(
                    {
                        "url": "http://agent.test/rest",
                        "protocolBinding": "HTTP+JSON",
                        "protocolVersion": "1.0",
                    }
                )
            ),
            "a JSON-RPC interface at 0.3": Serving(
                with_interface(
                    {
                        "url": "http://agent.test/a2a",
                        "protocolBinding": "JSONRPC",
                        "protocolVersion": "0.3",
                    }
                )
            ),
            "a relative interface URL": Serving(
                with_interface(
                    {"url": "/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
                )
            ),
        }
        for label, transport in unusable.items():
            with self.subTest(label), self.assertRaises(LugosError) as raised:
                await connect_a2a(url="http://agent.test", transport=transport)
            self.assertEqual(raised.exception.code, "a2a_unavailable", label)

    async def test_invalid_options(self) -> None:
        """given invalid options, when connectA2a is called, then it rejects with
        LugosConfigError before any request
        """
        remote = Serving(WEATHER_CARD)
        url = "http://agent.test"
        untyped = getattr(lugos.a2a, "connect_a2a")  # noqa: B009 (no transport: not typable)
        invalid = {
            # One tool call may ask for input at most max_rounds times: a positive integer.
            "max_rounds=0": lambda: connect_a2a(
                url=url, transport=remote, name="weather", max_rounds=0
            ),
            "a URL that is not absolute": lambda: connect_a2a(url="agent.test", transport=remote),
            # An origin is scheme://host:port, without a path.
            "an origins entry with a path": lambda: connect_a2a(
                url=url,
                transport=remote,
                name="weather",
                origins=["https://api.agent.test/a2a"],
            ),
            # The transport is required, the only way out to the network: a type checker refuses
            # None, and connect_a2a refuses it at run time too.
            "no transport": lambda: untyped(url=url, transport=None, name="weather"),
        }
        for label, refused in invalid.items():
            with self.subTest(label), self.assertRaises(LugosConfigError):
                await refused()
        self.assertEqual(remote.received, [])
