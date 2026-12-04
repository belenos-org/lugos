# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/send-a-conversation-to-a-chat-endpoint.test.ts
"""Send a conversation to a chat endpoint.

User task: know what a chat model call sends, to check an endpoint accepts it, or to stream a
model yourself without an agent. A chat model is a `ModelPort`: `stream(request, signal)` posts one
streamed chat-completions request and yields the reply's parts. Reference: the package README,
"Behaviour of chat(modelId).stream(request)".
"""

from dataclasses import replace

from lugos.core import (
    AbortController,
    AssistantMessage,
    FinishPart,
    FinishReason,
    JsonFormat,
    JsonValue,
    NamedTool,
    ProviderDataPart,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    ToolCall,
    ToolChoice,
    ToolMessage,
    ToolResult,
    ToolSpec,
    UserMessage,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.chat import DONE, INFERENCE_URL, Answer, Endpoint, choice, event, question


def recording_endpoint() -> Endpoint:
    """Return an endpoint that answers every request with "Done." and keeps each request."""
    reply = event(choice({"content": "Done."})) + event(choice({}, "stop")) + DONE
    return Endpoint(lambda _request: Answer(body=reply))


def signal() -> AbortController:
    """Return a controller whose signal never fires."""
    return AbortController()


class SendAConversationToAChatEndpointTest(OfflineAsyncTestCase):
    """Send a conversation to a chat endpoint."""

    async def test_roles(self) -> None:
        """given a conversation with a system message, user text, an assistant tool call and tool
        results, when a chat model call streams it, then each message maps to its chat role,
        provider data is left out and the reply comes back as parts
        """
        endpoint = recording_endpoint()
        model = http_provider(base_url=INFERENCE_URL, transport=endpoint).chat("m")
        request = replace(
            question("unused"),
            messages=(
                SystemMessage(content="Be brief."),
                UserMessage(content=(TextPart(text="a"), TextPart(text="b"))),
                AssistantMessage(
                    content=(
                        # State another wire format returned: chat completions has no field for it.
                        ProviderDataPart(source="open-responses/openai-compatible", data={}),
                        TextPart(text="Checking."),
                        ToolCall(call_id="c1", name="f", input='{"x":1}'),
                    )
                ),
                ToolMessage(
                    content=(
                        ToolResult(call_id="c1", name="f", kind="value", output={"y": 2}),
                        ToolResult(call_id="c2", name="g", kind="error", output="boom"),
                    )
                ),
                # A tool call whose input is not JSON is sent back as the model wrote it.
                AssistantMessage(content=(ToolCall(call_id="c3", name="h", input="{"),)),
            ),
        )
        parts = await collect(model.stream(request, signal().signal))

        body = endpoint.bodies()[0]
        assert isinstance(body, dict)
        self.assertEqual(
            body["messages"],
            [
                {"role": "system", "content": "Be brief."},
                {
                    "role": "user",
                    "content": [{"type": "text", "text": "a"}, {"type": "text", "text": "b"}],
                },
                {
                    "role": "assistant",
                    "content": "Checking.",
                    "tool_calls": [
                        {
                            "id": "c1",
                            "type": "function",
                            "function": {"name": "f", "arguments": '{"x":1}'},
                        }
                    ],
                },
                {"role": "tool", "tool_call_id": "c1", "content": '{"y":2}'},
                {"role": "tool", "tool_call_id": "c2", "content": "boom"},
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "c3",
                            "type": "function",
                            "function": {"name": "h", "arguments": "{"},
                        }
                    ],
                },
            ],
        )
        self.assertEqual(
            parts,
            [
                TextDeltaPart(delta="Done."),
                FinishPart(finish_reason=FinishReason(unified="stop", raw="stop")),
            ],
        )

    async def test_no_option(self) -> None:
        """given a request with no option set, when it is sent, then the body streams, asks for
        usage and holds nothing else
        """
        endpoint = recording_endpoint()
        model = http_provider(base_url=INFERENCE_URL, transport=endpoint).chat("m")

        await collect(model.stream(replace(question("Hi"), messages=()), signal().signal))

        self.assertEqual(
            endpoint.bodies()[0],
            {
                "model": "m",
                "messages": [],
                "stream": True,
                "stream_options": {"include_usage": True},
            },
        )

    async def test_tool_choices(self) -> None:
        """given tools and each tool choice, when a request is sent, then the tools go as functions
        and the choice as auto, none, required or a named function
        """
        endpoint = recording_endpoint()
        model = http_provider(base_url=INFERENCE_URL, transport=endpoint).chat("m")
        tools = (ToolSpec(name="f", description="d", input_schema={"type": "object"}),)
        choices: list[ToolChoice] = ["auto", "none", "required", NamedTool(name="f")]

        for tool_choice in choices:
            request = replace(question("Hi"), tools=tools, tool_choice=tool_choice)
            await collect(model.stream(request, signal().signal))

        bodies = [body for body in endpoint.bodies() if isinstance(body, dict)]
        self.assertEqual(
            [body["tool_choice"] for body in bodies],
            ["auto", "none", "required", {"type": "function", "function": {"name": "f"}}],
        )
        self.assertEqual(
            bodies[0]["tools"],
            [
                {
                    "type": "function",
                    "function": {"name": "f", "description": "d", "parameters": {"type": "object"}},
                }
            ],
        )

    async def test_options(self) -> None:
        """given a JSON response format, an output token limit, a temperature and a seed, when a
        request is sent, then they go as response_format json_schema, the configured max tokens
        field, temperature and seed
        """
        schema: dict[str, JsonValue] = {
            "type": "object",
            "properties": {"answer": {"type": "string"}},
        }
        request = replace(
            question("Answer in JSON."),
            response_format=JsonFormat(schema=schema),
            max_output_tokens=64,
            temperature=0,
            seed=7,
        )
        sent: list[JsonValue] = []
        default, completion = recording_endpoint(), recording_endpoint()
        await collect(
            http_provider(base_url=INFERENCE_URL, transport=default)
            .chat("m")
            .stream(request, signal().signal)
        )
        # Some endpoints ignore max_tokens and honour only max_completion_tokens.
        await collect(
            http_provider(
                base_url=INFERENCE_URL,
                transport=completion,
                max_tokens_field="max_completion_tokens",
            )
            .chat("m")
            .stream(request, signal().signal)
        )
        sent.extend([*default.bodies(), *completion.bodies()])

        first, second = sent
        assert isinstance(first, dict) and isinstance(second, dict)
        self.assertEqual(
            first["response_format"],
            {"type": "json_schema", "json_schema": {"name": "output", "schema": schema}},
        )
        self.assertEqual(first["stream_options"], {"include_usage": True})
        self.assertEqual((first["max_tokens"], first["temperature"], first["seed"]), (64, 0, 7))
        self.assertNotIn("max_completion_tokens", first)
        self.assertEqual(second["max_completion_tokens"], 64)
        self.assertNotIn("max_tokens", second)
