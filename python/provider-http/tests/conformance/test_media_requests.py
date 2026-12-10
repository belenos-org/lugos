# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PMD8: images, files and tool content in the three wire formats, against the reference.

The oracle is `conformance/fixtures/media/requests.json`, which the reference wrote through a
recording `fetch` (M21 T2). Each model call and each run goes here through a fake `HttpTransport`
answering with the fixture's replies, under `deny_network()`: the bodies sent must equal the
reference's as canonical JSON, URLs verbatim, and each Chat Completions refusal must be the
reference's.
"""

import json
from collections.abc import Sequence
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    ContentPart,
    ErrorPart,
    FilePart,
    HttpRequest,
    HttpResponse,
    ImagePart,
    JsonValue,
    Message,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    TextPart,
    Tool,
    ToolContext,
    ToolMessage,
    ToolResult,
    define_agent,
    event_to_json,
    message_from_json,
    part_from_json,
    tool_content,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import (
    OfflineAsyncTestCase,
    canonical,
    deny_network,
    fixed_clock,
    sequential_ids,
)

from ..support.cassettes import body_of
from ..support.fixtures import EVENTS

Format = Literal["chat", "responses", "messages"]

FIXTURE = json.loads((EVENTS.parent / "media" / "requests.json").read_text(encoding="utf-8"))


def _object(value: JsonValue) -> dict[str, JsonValue]:
    assert isinstance(value, dict), value
    return value


def _list(value: JsonValue) -> list[JsonValue]:
    assert isinstance(value, list), value
    return value


def _str(value: JsonValue) -> str:
    assert isinstance(value, str), value
    return value


def _int(value: JsonValue) -> int:
    assert isinstance(value, int), value
    return value


class Recording:
    """A fake `HttpTransport`: request n is answered with reply n as an event stream."""

    def __init__(self, replies: Sequence[str]) -> None:
        """Keep the replies, in order."""
        self.replies = list(replies)
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, then answer it with the next reply."""
        self.requests.append(request)
        if len(self.requests) > len(self.replies):
            raise AssertionError(f"no reply for request {len(self.requests)}")
        body = body_of(self.replies[len(self.requests) - 1].encode())
        return HttpResponse(status=200, headers={"content-type": "text/event-stream"}, body=body)

    def sent(self) -> JsonValue:
        """Return each request seen, its URL and its body as JSON, as the fixture writes it."""
        return [{"url": each.url, "body": json.loads(each.body)} for each in self.requests]


def model_of(format: Format, transport: Recording) -> ModelPort:
    """Return the fixture's model of `format` over `transport`."""
    options = _object(FIXTURE["provider"])
    provider = http_provider(
        base_url=_str(options["baseURL"]),
        max_retries=_int(options["maxRetries"]),
        api_key=lambda _signal: "test-key",
        transport=transport,
    )
    formats = _object(FIXTURE["formats"])
    model = _str(_object(formats[format])["model"])
    if format == "chat":
        return provider.chat(model)
    if format == "responses":
        return provider.responses(model)
    return provider.messages(model, max_tokens=_int(_object(formats["messages"])["maxTokens"]))


def replies(format: Format, names: Sequence[JsonValue]) -> list[str]:
    """Return the fixture's reply bodies of `format`, by name."""
    by_name = _object(_object(FIXTURE["replies"])[format])
    return [_str(by_name[_str(name)]) for name in names]


def format_of(value: JsonValue) -> Format:
    """Return the format a fixture entry names."""
    if value == "chat":
        return "chat"
    if value == "responses":
        return "responses"
    assert value == "messages", value
    return "messages"


class Error(Exception):
    """What a stub tool raises for a call id it has no outcome for, named as the reference's."""


def stub_tools(tools: Sequence[JsonValue], executed: list[str]) -> list[Tool[JsonValue]]:
    """Return the fixture's stub tools: each call id gives tool content, others raise."""

    def stub(tool: dict[str, JsonValue]) -> Tool[JsonValue]:
        calls = _object(tool["calls"])

        def execute(_input: JsonValue, ctx: ToolContext) -> object:
            executed.append(ctx.call_id)
            call = calls.get(ctx.call_id)
            if call is None:
                raise Error(f"no outcome for call {ctx.call_id}")
            outcome = _object(call)
            parts: list[ContentPart] = []
            for each in _list(outcome["content"]):
                part = part_from_json(each)
                assert isinstance(part, TextPart | ImagePart | FilePart), part
                parts.append(part)
            return tool_content(parts, outcome["output"])

        effect = tool["effect"]
        assert effect == "read", effect
        return Tool[JsonValue](
            name=_str(tool["name"]),
            description=_str(tool["description"]),
            input_schema=_object(tool["inputSchema"]),
            effect="read",
            execute=execute,
        )

    return [stub(_object(tool)) for tool in tools]


def output_only(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
    """Send each tool content result as a `value` result, without its parts: the README's remedy."""

    def view(message: Message) -> Message:
        if not isinstance(message, ToolMessage):
            return message
        results = tuple(
            ToolResult(call_id=each.call_id, name=each.name, kind="value", output=each.output)
            if each.kind == "content"
            else each
            for each in message.content
        )
        return ToolMessage(content=results)

    messages = tuple(view(each) for each in request.messages)
    return PreparedRequest(messages=messages, tools=request.tools)


def request_of(value: JsonValue) -> ModelRequest:
    """Return a fixture call's request: its messages, no tools, `auto`, text."""
    request = _object(value)
    assert request["tools"] == [] and request["toolChoice"] == "auto", request
    assert request["responseFormat"] == {"type": "text"}, request
    messages = tuple(message_from_json(each) for each in _list(request["messages"]))
    return ModelRequest(messages=messages)


class MediaRequestsTest(OfflineAsyncTestCase):
    """FR-PMD8, against `media/requests.json`."""

    async def test_calls(self) -> None:
        """FR-PMD8: given each format and input of media/requests.json (FR-MED5, FR-MED7,
        FR-MED8's inputs and tool content), under deny_network(), when the provider sends each
        model call over a fake HttpTransport, then each body equals the reference's as canonical
        JSON, URLs verbatim, and each Chat refusal is one error part mapping_unsupported, status
        0, not retryable, request_sent false, with no request seen
        """
        denial = deny_network()
        try:
            for entry in _list(FIXTURE["calls"]):
                call = _object(entry)
                format = format_of(call["format"])
                with self.subTest(format=format, name=call["name"]):
                    transport = Recording(replies(format, ["text"]))
                    model = model_of(format, transport)
                    signal = AbortController().signal
                    parts: list[ModelStreamPart] = [
                        part async for part in model.stream(request_of(call["request"]), signal)
                    ]
                    self.assertEqual(canonical(transport.sent()), canonical(call["sent"]))
                    refusal = call.get("refusal")
                    if refusal is None:
                        self.assertNotIsInstance(parts[0], ErrorPart)
                        continue
                    expected = _object(_object(refusal)["error"])
                    self.assertEqual(len(parts), 1)
                    part = parts[0]
                    assert isinstance(part, ErrorPart), part
                    error = part.error
                    assert isinstance(error, ProviderError), error
                    self.assertEqual(
                        (
                            part.request_sent,
                            type(error).__name__,
                            error.code,
                            error.status,
                            error.retryable,
                            error.message,
                        ),
                        (
                            False,
                            expected["name"],
                            expected["code"],
                            expected["status"],
                            expected["retryable"],
                            expected["message"],
                        ),
                    )
            self.assertEqual(list(denial.attempts), [])
        finally:
            denial.restore()

    async def test_runs(self) -> None:
        """FR-PMD8: given a run whose tool returns tool content in each format, and the same Chat
        run with a prepare_model middleware replacing tool content by its output, under
        deny_network(), when the runs go over a fake HttpTransport, then the requests and events
        equal the reference's: on Chat the tool ran once, the next model call is refused before
        any request and the run ends run.error mapping_unsupported with no usage charged for it;
        with the middleware Chat sends; nothing but the transport is reached
        """
        denial = deny_network()
        try:
            for entry in _list(FIXTURE["runs"]):
                case = _object(entry)
                format = format_of(case["format"])
                with self.subTest(format=format, name=case["name"]):
                    setup = _object(case["run"])
                    agent = _object(setup["agent"])
                    clock = _object(agent["clock"])
                    budget = _object(agent["budget"])
                    transport = Recording(replies(format, _list(case["replies"])))
                    executed: list[str] = []
                    middleware = [
                        Middleware(prepare_model=output_only)
                        for name in _list(case["middleware"])
                        if name == "tool-content-as-value"
                    ]
                    self.assertEqual(len(middleware), len(_list(case["middleware"])))
                    runner = define_agent(
                        name=_str(agent["name"]),
                        model=model_of(format, transport),
                        budget=Budget(max_steps=_int(budget["maxSteps"])),
                        tools=stub_tools(_list(agent["tools"]), executed),
                        middleware=middleware,
                        clock=fixed_clock(_int(clock["start"]), _int(clock["step"])),
                        ids=sequential_ids(_str(_object(setup["ids"])["prefix"])),
                    )
                    run = runner.run(_str(setup["input"]))
                    events: list[AgentEvent] = [event async for event in run]
                    await run.result
                    written: list[JsonValue] = [event_to_json(event) for event in events]
                    self.assertEqual(canonical(transport.sent()), canonical(case["sent"]))
                    self.assertEqual(canonical(written), canonical(case["events"]))
                    self.assertEqual(len(executed), 1)
            self.assertEqual(list(denial.attempts), [])
        finally:
            denial.restore()
