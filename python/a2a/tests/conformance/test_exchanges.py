# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The reference's A2A exchanges, replayed (ADR 0024, section 7; FR-PRO15).

`conformance/fixtures/a2a/exchanges/` holds what the reference sent and received against the
official JS server (a direct message, completed, failed and rejected tasks, an `INPUT_REQUIRED`
task resumed once) and against the ACTS `CLIENT-PARSE` golden payloads. Python connects through a
transport that answers each request with the recorded answer, under the suite's network denial:
its requests must equal the reference's (method, URL, headers, body as canonical JSON), and each
run must give the reference's tool results and questions.
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    JsonValue,
    ModelStreamPart,
    RunResult,
    ToolResult,
    part_to_json,
    stream_part_from_json,
)
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.runs import resume_approved, scripted_agent, tool_results_in
from ..support.server import as_object, respond

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "a2a"
EXCHANGES = FIXTURES / "exchanges"


def read(path: Path) -> JsonValue:
    """Return the JSON value of `path`."""
    return json.loads(path.read_text("utf-8"))


def as_list(value: JsonValue) -> list[JsonValue]:
    """Return `value` as a JSON array, or an empty one."""
    return value if isinstance(value, list) else []


def sent(request: HttpRequest) -> JsonValue:
    """Return `request` in the fixtures' form: headers by lower-case name, body canonical."""
    headers: list[JsonValue] = [
        [name.lower(), value]
        for name, value in sorted(request.headers.items(), key=lambda h: h[0].lower())
    ]
    body = canonical(json.loads(request.body)) if request.body else None
    return {"method": request.method, "url": request.url, "headers": headers, "body": body}


class Replay:
    """An `HttpTransport` answering each request with the next recorded answer."""

    def __init__(self, exchanges: Sequence[JsonValue]) -> None:
        """Keep the exchanges."""
        self.answers = [as_object(as_object(exchange).get("response")) for exchange in exchanges]
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, then give the next recorded answer."""
        signal.throw_if_aborted()
        if len(self.requests) >= len(self.answers):
            raise AssertionError(
                f"request {len(self.requests) + 1} was not recorded: {request.url}"
            )
        answer = self.answers[len(self.requests)]
        self.requests.append(request)
        status = answer.get("status")
        content_type = answer.get("contentType")
        return respond(
            status if isinstance(status, int) else 0,
            str(answer.get("body")),
            content_type if isinstance(content_type, str) else "application/json",
        )


def script_of(value: JsonValue) -> list[list[ModelStreamPart]]:
    """Return the scripted model turns of a fixture."""
    return [[stream_part_from_json(part) for part in as_list(turn)] for turn in as_list(value)]


def summary(result: RunResult, results: Sequence[ToolResult]) -> JsonValue:
    """Return a run as the fixtures summarise it."""
    approvals = result.state.approvals if result.state is not None else ()
    return {
        "stopReason": result.stop_reason,
        "toolResults": [part_to_json(part) for part in results],
        "asked": [
            request.elicitation.message if request.elicitation is not None else ""
            for request in approvals
        ],
    }


def headers_of(value: JsonValue) -> Mapping[str, str]:
    """Return the fixture's headers."""
    return {key: str(item) for key, item in as_object(value).items()}


class ExchangesTest(OfflineAsyncTestCase):
    """Python's requests and results over the reference's recorded A2A exchanges."""

    async def test_replays_every_exchange(self) -> None:
        """FR-PRO15: given the A2A exchanges recorded from the official JS server and the ACTS
        CLIENT-PARSE payloads, replayed through a fake HttpTransport under deny_network(), when
        connect_a2a connects and the runs call the tool, then the card, SendMessage bodies and
        headers equal the reference's, each reply gives the reference's tool result or
        interrupt, and nothing leaves but through the transport
        """
        cases = sorted(EXCHANGES.glob("*.json"))
        self.assertEqual(len(cases), 11)
        for path in cases:
            with self.subTest(path.name):
                fixture = as_object(read(path))
                exchanges = as_list(fixture.get("exchanges"))
                transport = Replay(exchanges)
                fixed = headers_of(fixture.get("headers"))
                connection = await connect_a2a(
                    url=str(fixture.get("url")),
                    transport=transport,
                    headers=lambda fixed=fixed: fixed,
                    name="weather",
                )
                tool = connection.tool
                self.assertEqual(
                    {
                        "name": tool.name,
                        "description": tool.description,
                        "inputSchema": tool.input_schema,
                        "effect": tool.effect,
                    },
                    fixture.get("tool"),
                )
                scripted = scripted_agent([tool], script_of(fixture.get("script")))
                result = await scripted.agent.run("Ask the remote agent.").result
                runs = [summary(result, tool_results_in(scripted.model.requests, 1))]
                for answer in as_list(fixture.get("answer")):
                    if result.state is None:
                        self.fail("the run did not interrupt")
                    result = await resume_approved(scripted.agent, result.state, answer)
                    runs.append(
                        summary(result, tool_results_in(scripted.model.requests, len(runs)))
                    )
                self.assertEqual(
                    [canonical(run) for run in runs],
                    [canonical(run) for run in as_list(fixture.get("runs"))],
                )
                self.assertEqual(
                    [sent(request) for request in transport.requests],
                    [as_object(exchange).get("request") for exchange in exchanges],
                )
