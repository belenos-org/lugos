# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/provider-http/test/acceptance/media.test.ts once the pin moves (ADR 0026 §7).
"""FR-MED5 to FR-MED8 and FR-MED17: image and file parts in the three wire formats.

Over a recording transport. The expected bodies are the reference test's, hand-built from each
format's documentation; Open Responses bodies are also checked against the vendored excerpt. Each
base64 payload is recorded as its byte size and SHA-256, never as its bytes: the test replaces
each payload it sends by that record before comparing.
"""

import base64
import hashlib
import json
from collections.abc import Callable, Sequence
from typing import Literal

from lugos.core import (
    AbortController,
    AgentEvent,
    AssistantMessage,
    Budget,
    ContentPart,
    ErrorPart,
    FilePart,
    ImagePart,
    JsonValue,
    Message,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    RunFailed,
    RunFinished,
    RunInput,
    TextPart,
    Tool,
    ToolCall,
    ToolMessage,
    ToolResult,
    UsageReported,
    UserMessage,
    define_agent,
    tool_content,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, deny_network

from ..support.cassettes import CASSETTES
from ..support.chat import Answer, Endpoint
from .test_responses_schema import Excerpt, validate

Format = Literal["chat", "responses", "messages"]

BASE_URL = "https://api.example.invalid/v1"

# A real 1x1 PNG and a one-page PDF, base64-encoded.
PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAC"
    "hwGA60e6kgAAAABJRU5ErkJggg=="
)
PDF = (
    "JVBERi0xLjAKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqIDIgMCBvYmo8PC9UeXBlL1Bh"
    "Z2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iaiAzIDAgb2JqPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCAzIDNd"
    "L1BhcmVudCAyIDAgUj4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSPj4KJSVFT0YK"
)
# The two payloads as the fixtures record them: byte size and SHA-256 of the decoded bytes.
PNG_RECORD = "<70 bytes, sha256 497790947d4666760ce38f3c00e852c71fdb66cae849bae8e9ede352719e1581>"
PDF_RECORD = "<189 bytes, sha256 cd9286fff7c20f29cccbe2d9b6474ca9b4f2ebbf5214345aabefd07aff4a9ba1>"

IMAGE_URL = "https://example.test/chart.png?sig=x"
PDF_URL = "https://example.test/report.pdf?sig=y"


def record(data: str) -> str:
    """Return a payload's record, computed from its bytes."""
    raw = base64.b64decode(data)
    return f"<{len(raw)} bytes, sha256 {hashlib.sha256(raw).hexdigest()}>"


def text(value: str) -> TextPart:
    """Return a text part."""
    return TextPart(text=value)


png = ImagePart(media_type="image/png", data=PNG)
png_by_url = ImagePart(media_type="image/png", url=IMAGE_URL)
pdf = FilePart(media_type="application/pdf", filename="report.pdf", data=PDF)
pdf_by_url = FilePart(media_type="application/pdf", url=PDF_URL)

# FR-MED5's user messages: one text part; text and inline PNG; PNG by URL; inline PDF.
INPUTS: Sequence[tuple[ContentPart, ...]] = (
    (text("Describe the chart."),),
    (text("Describe the chart."), png),
    (png_by_url,),
    (text("Summarise the report."), pdf),
)

# A tool exchange whose first result is tool content with an image and a PDF.
TOOL_EXCHANGE: tuple[Message, ...] = (
    UserMessage(content=(text("Plot the sales."),)),
    AssistantMessage(
        content=(
            ToolCall(call_id="call_1", name="plot", input="{}"),
            ToolCall(call_id="call_2", name="count", input="{}"),
        )
    ),
    ToolMessage(
        content=(
            ToolResult(
                call_id="call_1",
                name="plot",
                kind="content",
                output={"months": 12},
                content=(text("Chart:"), png, pdf),
            ),
            ToolResult(call_id="call_2", name="count", kind="value", output=3),
        )
    ),
)

REPLIES: dict[Format, tuple[str, str]] = {
    "chat": (
        "contract/text-reply/001-post-v1-chat-completions.json",
        "contract/tool-call-reply/001-post-v1-chat-completions.json",
    ),
    "responses": (
        "responses-contract/text-reply/001-post-v1-responses.json",
        "responses-contract/tool-call-reply/001-post-v1-responses.json",
    ),
    "messages": (
        "messages-contract/text-reply/001-post-v1-messages.json",
        "messages-contract/tool-call-reply/001-post-v1-messages.json",
    ),
}

MODELS: dict[Format, Callable[[HttpProvider], ModelPort]] = {
    "chat": lambda provider: provider.chat("m"),
    "responses": lambda provider: provider.responses("m"),
    "messages": lambda provider: provider.messages("m", max_tokens=64),
}


def reply(format: Format, kind: Literal["text", "tool_call"]) -> str:
    """Return the response body of a hand-written cassette of this package."""
    path = CASSETTES / REPLIES[format][0 if kind == "text" else 1]
    body = json.loads(path.read_text("utf-8"))["response"]["body"]
    assert isinstance(body, str), path
    return body


def recording(format: Format, replies: Sequence[str]) -> tuple[ModelPort, Endpoint]:
    """Return a model of `format` whose transport answers request n with stream n of `replies`."""
    count: list[None] = []

    def answer(_request: object) -> Answer:
        count.append(None)
        if len(count) > len(replies):
            raise AssertionError(f"no reply for request {len(count)}")
        return Answer(body=replies[len(count) - 1])

    endpoint = Endpoint(answer)
    provider = http_provider(
        base_url=BASE_URL, api_key=lambda _signal: "test-key", transport=endpoint, max_retries=0
    )
    return MODELS[format](provider), endpoint


def recorded(endpoint: Endpoint) -> list[JsonValue]:
    """Return each body sent, with each payload replaced by its record."""
    return [
        json.loads(request.body.decode().replace(PNG, record(PNG)).replace(PDF, record(PDF)))
        for request in endpoint.requests
    ]


async def parts_of(model: ModelPort, messages: Sequence[Message]) -> list[ModelStreamPart]:
    """Return the parts of one model call of `messages`."""
    request = ModelRequest(messages=tuple(messages))
    return [part async for part in model.stream(request, AbortController().signal)]


async def bodies(format: Format, messages: Sequence[Sequence[Message]]) -> list[JsonValue]:
    """Send each message list through one model call of `format`; return the bodies, recorded."""
    model, endpoint = recording(format, [reply(format, "text")] * len(messages))
    for each in messages:
        await parts_of(model, each)
    return recorded(endpoint)


USER_MESSAGES: Sequence[tuple[Message, ...]] = [
    (UserMessage(content=content),) for content in INPUTS
]


def field(body: JsonValue, name: str) -> JsonValue:
    """Return a field of a body."""
    assert isinstance(body, dict), body
    return body[name]


def output_only(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
    """Send each tool content result as a `value` result, without its parts: the README's remedy."""

    def view(message: Message) -> Message:
        if not isinstance(message, ToolMessage):
            return message
        return ToolMessage(
            content=tuple(
                ToolResult(call_id=each.call_id, name=each.name, kind="value", output=each.output)
                if each.kind == "content"
                else each
                for each in message.content
            )
        )

    return PreparedRequest(messages=tuple(map(view, request.messages)), tools=request.tools)


class Run:
    """What a run whose tool returns tool content did: executions, requests and events."""

    def __init__(self) -> None:
        """Start with nothing done."""
        self.executed = 0
        self.sent: list[JsonValue] = []
        self.events: list[AgentEvent] = []


async def run(format: Format, middleware: Sequence[Middleware] = ()) -> Run:
    """Run a forecaster whose tool returns tool content, through `format`."""
    done = Run()

    def execute(_input: JsonValue, _ctx: object) -> object:
        done.executed += 1
        return tool_content([text("Radar:"), png], {"sky": "clear"})

    weather = Tool[JsonValue](
        name="get_weather",
        description="Returns the current weather in a city.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute,
    )
    model, endpoint = recording(format, [reply(format, "tool_call"), reply(format, "text")])
    agent = define_agent(
        name="forecaster",
        model=model,
        tools=[weather],
        middleware=middleware,
        budget=Budget(max_steps=2),
    )
    done.events = [event async for event in agent.run("What is the weather in Paris?")]
    done.sent = recorded(endpoint)
    return done


class MediaTest(OfflineAsyncTestCase):
    """httpProvider with media parts."""

    async def test_chat_bodies(self) -> None:
        """FR-MED5: given user messages with one text part, text and an inline PNG, a PNG by URL
        and an inline PDF with its filename, when httpProvider({fetch}).chat(…) sends them over a
        recording fetch, then the bodies equal the hand-built fixtures (image_url.url a data URL
        or the URL, file.file_data a data URL with filename), one text part stays a string, and
        each payload is recorded as its byte size and SHA-256
        """
        self.assertEqual([record(PNG), record(PDF)], [PNG_RECORD, PDF_RECORD])
        sent = await bodies("chat", USER_MESSAGES)

        self.assertEqual(
            [field(body, "messages") for body in sent],
            [
                [{"role": "user", "content": "Describe the chart."}],
                [
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": "Describe the chart."},
                            {
                                "type": "image_url",
                                "image_url": {"url": f"data:image/png;base64,{PNG_RECORD}"},
                            },
                        ],
                    }
                ],
                [
                    {
                        "role": "user",
                        "content": [{"type": "image_url", "image_url": {"url": IMAGE_URL}}],
                    }
                ],
                [
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": "Summarise the report."},
                            {
                                "type": "file",
                                "file": {
                                    "filename": "report.pdf",
                                    "file_data": f"data:application/pdf;base64,{PDF_RECORD}",
                                },
                            },
                        ],
                    }
                ],
            ],
        )

    async def test_chat_refusals(self) -> None:
        """FR-MED6: given Chat Completions with a tool returning tool content, and a PDF by URL,
        and the same runs on Responses and Messages, when the runs go, then on Chat the tool ran
        once, the next model call yields an error part ProviderError mapping_unsupported of status
        0, not retryable, requestSent false, with no request seen for it, and the run ends
        run.error with that code and no usage charged for it; with a prepareModel middleware
        replacing tool content by its output Chat sends; the other two formats send
        """
        # The model calls alone: each refused before any request.
        for messages in (TOOL_EXCHANGE, (UserMessage(content=(pdf_by_url,)),)):
            model, endpoint = recording("chat", [])
            parts = await parts_of(model, messages)
            self.assertEqual(endpoint.requests, [])
            self.assertEqual(len(parts), 1)
            part = parts[0]
            assert isinstance(part, ErrorPart), part
            self.assertIs(part.request_sent, False)
            error = part.error
            assert isinstance(error, ProviderError), error
            self.assertEqual(
                (error.code, error.status, error.retryable), ("mapping_unsupported", 0, False)
            )

        # A run whose tool returns tool content.
        chat = await run("chat")
        self.assertEqual(chat.executed, 1)
        self.assertEqual(len(chat.sent), 1)
        usages = [event for event in chat.events if isinstance(event, UsageReported)]
        self.assertEqual(len(usages), 1)
        last = chat.events[-1]
        assert isinstance(last, RunFailed), last
        self.assertEqual(last.error.code, "mapping_unsupported")

        # The README's remedy: a middleware that sends each tool content's output alone.
        remedied = await run("chat", [Middleware(prepare_model=output_only)])
        self.assertEqual(len(remedied.sent), 2)
        messages = field(remedied.sent[1], "messages")
        assert isinstance(messages, list)
        self.assertIn(
            {"role": "tool", "tool_call_id": "call-1", "content": '{"sky":"clear"}'}, messages
        )
        finished = remedied.events[-1]
        assert isinstance(finished, RunFinished), finished
        self.assertEqual(finished.stop_reason, "end")

        for format in ("responses", "messages"):
            sent = await run(format)
            self.assertEqual(len(sent.sent), 2, format)
            finished = sent.events[-1]
            assert isinstance(finished, RunFinished), (format, finished)
            self.assertEqual(finished.stop_reason, "end", format)

    async def test_responses_bodies(self) -> None:
        """FR-MED7: given the FR-MED5 inputs and tool content with an image and a PDF, when
        httpProvider(…).responses(…) sends them, then the parts are input_text,
        input_image.image_url and input_file (file_data a data URL, file_url, filename), tool
        content gives an output array whose text comes first, a value result stays a string, and
        every body validates against the vendored CreateResponseBody
        """
        sent = await bodies(
            "responses",
            [*USER_MESSAGES, (UserMessage(content=(pdf_by_url,)),), TOOL_EXCHANGE],
        )

        def user(*content: JsonValue) -> list[JsonValue]:
            return [{"type": "message", "role": "user", "content": list(content)}]

        self.assertEqual(
            [field(body, "input") for body in sent],
            [
                user({"type": "input_text", "text": "Describe the chart."}),
                user(
                    {"type": "input_text", "text": "Describe the chart."},
                    {"type": "input_image", "image_url": f"data:image/png;base64,{PNG_RECORD}"},
                ),
                user({"type": "input_image", "image_url": IMAGE_URL}),
                user(
                    {"type": "input_text", "text": "Summarise the report."},
                    {
                        "type": "input_file",
                        "filename": "report.pdf",
                        "file_data": f"data:application/pdf;base64,{PDF_RECORD}",
                    },
                ),
                user({"type": "input_file", "file_url": PDF_URL}),
                [
                    *user({"type": "input_text", "text": "Plot the sales."}),
                    {
                        "type": "function_call",
                        "call_id": "call_1",
                        "name": "plot",
                        "arguments": "{}",
                    },
                    {
                        "type": "function_call",
                        "call_id": "call_2",
                        "name": "count",
                        "arguments": "{}",
                    },
                    {
                        "type": "function_call_output",
                        "call_id": "call_1",
                        "output": [
                            {"type": "input_text", "text": '{"months":12}'},
                            {"type": "input_text", "text": "Chart:"},
                            {
                                "type": "input_image",
                                "image_url": f"data:image/png;base64,{PNG_RECORD}",
                            },
                            {
                                "type": "input_file",
                                "filename": "report.pdf",
                                "file_data": f"data:application/pdf;base64,{PDF_RECORD}",
                            },
                        ],
                    },
                    {"type": "function_call_output", "call_id": "call_2", "output": "3"},
                ],
            ],
        )

        excerpt = Excerpt()
        for body in sent:
            self.assertEqual(validate(excerpt, body, excerpt.body, "body"), [])
        # The check catches a part outside the schema.
        assert isinstance(sent[0], dict)
        planted: JsonValue = {**sent[0], "input": [{"type": "input_image", "image_url": 1}]}
        self.assertNotEqual(validate(excerpt, planted, excerpt.body, "body"), [])

    async def test_messages_bodies(self) -> None:
        """FR-MED8: given the FR-MED7 inputs, when httpProvider(…).messages(…) sends them, then
        images and PDFs are image and document blocks with a base64 source and a separate
        media_type, or a url source, title from filename, and tool_result.content is a text block
        then one block per part
        """
        sent = await bodies(
            "messages",
            [*USER_MESSAGES, (UserMessage(content=(pdf_by_url,)),), TOOL_EXCHANGE],
        )

        def user(*content: JsonValue) -> list[JsonValue]:
            return [{"role": "user", "content": list(content)}]

        image: JsonValue = {
            "type": "image",
            "source": {"type": "base64", "media_type": "image/png", "data": PNG_RECORD},
        }
        document: JsonValue = {
            "type": "document",
            "source": {"type": "base64", "media_type": "application/pdf", "data": PDF_RECORD},
            "title": "report.pdf",
        }
        self.assertEqual(
            [field(body, "messages") for body in sent],
            [
                user({"type": "text", "text": "Describe the chart."}),
                user({"type": "text", "text": "Describe the chart."}, image),
                user({"type": "image", "source": {"type": "url", "url": IMAGE_URL}}),
                user({"type": "text", "text": "Summarise the report."}, document),
                user({"type": "document", "source": {"type": "url", "url": PDF_URL}}),
                [
                    *user({"type": "text", "text": "Plot the sales."}),
                    {
                        "role": "assistant",
                        "content": [
                            {"type": "tool_use", "id": "call_1", "name": "plot", "input": {}},
                            {"type": "tool_use", "id": "call_2", "name": "count", "input": {}},
                        ],
                    },
                    *user(
                        {
                            "type": "tool_result",
                            "tool_use_id": "call_1",
                            "content": [
                                {"type": "text", "text": '{"months":12}'},
                                {"type": "text", "text": "Chart:"},
                                image,
                                document,
                            ],
                        },
                        {"type": "tool_result", "tool_use_id": "call_2", "content": "3"},
                    ),
                ],
            ],
        )

    async def test_urls_verbatim(self) -> None:
        """FR-MED17: given runs with URL parts through the three formats, under denyNetwork(), when
        the model calls are made, then the only request is the recording fetch’s, the URL appears
        verbatim in its body and nothing else is fetched
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        inputs: dict[Format, RunInput] = {
            "chat": (text("Describe the chart."), png_by_url),
            "responses": (text("Describe both."), png_by_url, pdf_by_url),
            "messages": (text("Describe both."), png_by_url, pdf_by_url),
        }
        denial = deny_network()
        try:
            formats: tuple[Format, ...] = ("chat", "responses", "messages")
            for format in formats:
                model, endpoint = recording(format, [reply(format, "text")])
                agent = define_agent(name="reader", model=model, budget=Budget(max_steps=1))
                events = [event async for event in agent.run(inputs[format])]

                finished = events[-1]
                assert isinstance(finished, RunFinished), (format, finished)
                self.assertEqual(finished.stop_reason, "end", format)
                self.assertEqual(
                    [request.url.split("/v1/")[0] for request in endpoint.requests],
                    ["https://api.example.invalid"],
                    format,
                )
                self.assertIn(json.dumps(IMAGE_URL), endpoint.requests[0].body.decode(), format)
                if format != "chat":
                    self.assertIn(json.dumps(PDF_URL), endpoint.requests[0].body.decode(), format)
            self.assertEqual(list(denial.attempts), [])
        finally:
            denial.restore()
