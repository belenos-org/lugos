# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/connect-an-open-responses-endpoint.test.ts
"""Connect an Open Responses endpoint.

User task: run an agent on an Open Responses endpoint (`POST /responses`), keeping the model's
reasoning across a tool loop. `provider.responses(model_id)` is stateless: each model call sends
the whole history with `store: false`. A reasoning item comes back as provider data and is sent at
the next model call, in its place. Guide: docs/guides/provider-http.md, "The steps" (6); the
package README, "Behaviour of responses(modelId).stream(request)".
"""

import json
from collections.abc import Callable, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    AssistantMessage,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonFormat,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    ProviderDataPart,
    ReportedUsage,
    TextPart,
    Tool,
    ToolCall,
    ToolSpec,
    Usage,
    UserMessage,
    define_agent,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import body_of

BASE_URL = "https://inference.example.com/v1"
Event = dict[str, JsonValue]


def sse(events: Sequence[JsonValue]) -> HttpResponse:
    """Return a 200 event stream holding each event as one `data` field."""
    body = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
    headers = {"content-type": "text/event-stream"}
    return HttpResponse(status=200, headers=headers, body=body_of(body.encode()))


def added(index: int, item: JsonValue) -> Event:
    """Return an `output_item.added` event."""
    return {"type": "response.output_item.added", "output_index": index, "item": item}


def done(index: int, item: JsonValue) -> Event:
    """Return an `output_item.done` event."""
    return {"type": "response.output_item.done", "output_index": index, "item": item}


def arguments_delta(index: int, delta: str) -> Event:
    """Return a `function_call_arguments.delta` event with an empty item id."""
    return {
        "type": "response.function_call_arguments.delta",
        "item_id": "",
        "output_index": index,
        "delta": delta,
    }


def call(call_id: str, name: str, arguments: str = "") -> Event:
    """Return a `function_call` item with an empty id."""
    return {
        "type": "function_call",
        "id": "",
        "call_id": call_id,
        "name": name,
        "arguments": arguments,
    }


def completed(usage: JsonValue = None, output: Sequence[JsonValue] = ()) -> Event:
    """Return a `response.completed` event."""
    response: Event = {"status": "completed", "output": list(output)}
    if usage is not None:
        response["usage"] = usage
    return {"type": "response.completed", "response": response}


class Endpoint:
    """An HTTP transport whose answers `reply` gives, keeping each body it is sent."""

    def __init__(self, reply: Callable[[int], HttpResponse]) -> None:
        """Keep the reply function; it receives the number of bodies sent so far."""
        self.reply = reply
        self.bodies: list[dict[str, JsonValue]] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Keep the body, then answer."""
        body: dict[str, JsonValue] = json.loads(request.body)
        self.bodies.append(body)
        return self.reply(len(self.bodies))


def model_streaming(
    events: Sequence[JsonValue], *, reasoning_text: bool = False
) -> tuple[ModelPort, Endpoint]:
    """Return a responses model whose endpoint streams `events`, and that endpoint."""
    endpoint = Endpoint(lambda _count: sse(events))
    provider = http_provider(name="p", base_url=BASE_URL, transport=endpoint)
    return provider.responses("m", reasoning_text=reasoning_text), endpoint


def question(text: str = "Hi") -> ModelRequest:
    """Return a request with one user question."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text=text),)),))


async def drain(model: ModelPort, request: ModelRequest) -> list[ModelStreamPart]:
    """Return every part of the model's reply to `request`."""
    return [part async for part in model.stream(request, AbortController().signal)]


def tool(name: str, output: JsonValue) -> Tool[JsonValue]:
    """Return a read tool answering `output`."""
    return Tool[JsonValue](
        name=name,
        description=f"The {name} in a place.",
        input_schema={"type": "object"},
        effect="read",
        execute=lambda _input, _ctx: output,
    )


class ConnectAnOpenResponsesEndpointTest(OfflineAsyncTestCase):
    """Connect an Open Responses endpoint."""

    async def test_reasoning_in_place(self) -> None:
        """given an agent with two tools and a server that reasons between two function calls,
        when the agent runs, then the reasoning item goes back in its place without its id, the
        tool results go as function_call_output items, and every request is stateless
        """
        reasoning: Event = {
            "type": "reasoning",
            "id": "rs_1",
            "summary": [{"type": "summary_text", "text": "Then the time."}],
            "content": [{"type": "reasoning_text", "text": "Raw thoughts."}],
            "encrypted_content": "enc-1",
        }

        def reply(count: int) -> HttpResponse:
            if count == 1:
                return sse(
                    [
                        added(0, call("c1", "weather")),
                        arguments_delta(0, '{"city":'),
                        arguments_delta(0, '"Paris"}'),
                        done(1, reasoning),
                        done(2, call("c2", "time", '{"tz":"CET"}')),
                        completed({"input_tokens": 40, "output_tokens": 30}),
                    ]
                )
            message: Event = {"type": "message", "id": "msg_1", "role": "assistant", "content": []}
            return sse(
                [
                    added(0, message),
                    {"type": "response.output_text.delta", "output_index": 0, "delta": "Clear, "},
                    {"type": "response.output_text.delta", "output_index": 0, "delta": "12:00."},
                    completed({"input_tokens": 70, "output_tokens": 6}),
                ]
            )

        endpoint = Endpoint(reply)
        provider = http_provider(
            name="p",
            base_url=BASE_URL,
            transport=endpoint,
            # Servers send encrypted reasoning only when asked.
            body={"include": ["reasoning.encrypted_content"]},
        )
        agent = define_agent(
            name="weather",
            instructions="You report the weather.",
            model=provider.responses("m"),
            tools=[tool("weather", {"sky": "clear"}), tool("time", {"time": "12:00"})],
            budget=Budget(max_steps=3),
        )

        result = await agent.run("Weather and time in Paris?").result

        self.assertEqual(
            (result.stop_reason, result.output, result.usage),
            ("end", "Clear, 12:00.", Usage(input_tokens=110, output_tokens=36)),
        )
        system: JsonValue = {
            "type": "message",
            "role": "system",
            "content": "You report the weather.",
        }
        asked: JsonValue = {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": "Weather and time in Paris?"}],
        }
        self.assertEqual(
            endpoint.bodies[0],
            {
                "model": "m",
                "input": [system, asked],
                "tools": [
                    {
                        "type": "function",
                        "name": "weather",
                        "description": "The weather in a place.",
                        "parameters": {"type": "object"},
                        "strict": False,
                    },
                    {
                        "type": "function",
                        "name": "time",
                        "description": "The time in a place.",
                        "parameters": {"type": "object"},
                        "strict": False,
                    },
                ],
                "tool_choice": "auto",
                "include": ["reasoning.encrypted_content"],
                "stream": True,
                "store": False,
            },
        )
        self.assertEqual(
            endpoint.bodies[1]["input"],
            [
                system,
                asked,
                {
                    "type": "function_call",
                    "call_id": "c1",
                    "name": "weather",
                    "arguments": '{"city":"Paris"}',
                },
                {
                    "type": "reasoning",
                    "summary": reasoning["summary"],
                    "encrypted_content": "enc-1",
                },
                {
                    "type": "function_call",
                    "call_id": "c2",
                    "name": "time",
                    "arguments": '{"tz":"CET"}',
                },
                {"type": "function_call_output", "call_id": "c1", "output": '{"sky":"clear"}'},
                {"type": "function_call_output", "call_id": "c2", "output": '{"time":"12:00"}'},
            ],
        )

    async def test_options(self) -> None:
        """given a JSON response format, a named tool choice, an output token limit, a temperature
        and a seed, when a request is sent, then they map to text.format, a named function,
        max_output_tokens and temperature, and the seed is not sent
        """
        model, endpoint = model_streaming([completed()])
        schema: dict[str, JsonValue] = {"type": "object"}

        await drain(
            model,
            ModelRequest(
                messages=question().messages,
                tools=(ToolSpec(name="f", description="d", input_schema=schema),),
                tool_choice=NamedTool(name="f"),
                response_format=JsonFormat(schema=schema),
                max_output_tokens=8,
                temperature=0,
                seed=7,
            ),
        )

        body = endpoint.bodies[0]
        self.assertEqual(body["tool_choice"], {"type": "function", "name": "f"})
        self.assertEqual(
            body["text"], {"format": {"type": "json_schema", "name": "output", "schema": schema}}
        )
        self.assertEqual((body["max_output_tokens"], body["temperature"]), (8, 0))
        self.assertNotIn("seed", body)

    async def test_terminal_events(self) -> None:
        """given a single tool call and each terminal event, when the reply is read, then
        completed with a tool call finishes tool-calls, incomplete gives length, content-filter or
        other, and a stream with no terminal event finishes interrupted after the tool call it
        streamed
        """

        async def finish_of(events: Sequence[JsonValue]) -> ModelStreamPart:
            return (await drain(model_streaming(events)[0], question()))[-1]

        def unified(part: ModelStreamPart) -> str:
            assert isinstance(part, FinishPart), part
            return part.finish_reason.unified

        def incomplete(reason: str) -> Event:
            return {
                "type": "response.incomplete",
                "response": {
                    "status": "incomplete",
                    "incomplete_details": {"reason": reason},
                    "output": [],
                },
            }

        one_call = [added(0, call("c1", "f", "{}"))]
        self.assertEqual(
            await finish_of([*one_call, completed({"input_tokens": 5, "output_tokens": 2})]),
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls", raw="completed"),
                usage=ReportedUsage(input_tokens=5, output_tokens=2),
            ),
        )
        self.assertEqual(
            await finish_of([completed()]),
            FinishPart(finish_reason=FinishReason(unified="stop", raw="completed")),
        )
        self.assertEqual(unified(await finish_of([incomplete("max_output_tokens")])), "length")
        self.assertEqual(unified(await finish_of([incomplete("content_filter")])), "content-filter")
        self.assertEqual(unified(await finish_of([incomplete("something_new")])), "other")
        self.assertEqual(
            await drain(model_streaming(one_call)[0], question()),
            [
                ToolCall(call_id="c1", name="f", input="{}"),
                FinishPart(finish_reason=FinishReason(unified="interrupted")),
            ],
        )

    async def test_out_of_order_calls(self) -> None:
        """given function calls with empty item ids, out of order, a finished item without
        arguments and a function call found only in the terminal output, when the reply is read,
        then each tool call keeps its own arguments and they come out in output order, the late
        one last
        """
        # Regression test of the M7 judge's findings F1 and F2 (empty item ids, a done item
        # without arguments): keep it when rationalising (G-2).
        model, _ = model_streaming(
            [
                added(2, call("c3", "h", '{"c":3}')),
                added(0, call("c1", "f")),
                arguments_delta(0, '{"a":1}'),
                added(1, call("c2", "g")),
                arguments_delta(1, '{"b":2}'),
                # The finished item of c1 carries no arguments: the streamed ones stay.
                done(0, {"type": "function_call", "id": "", "call_id": "c1", "name": "f"}),
                completed(None, [call("c1", "f", '{"a":1}'), call("c4", "k", '{"d":4}')]),
            ]
        )

        parts = await drain(model, question())

        self.assertEqual(
            [part for part in parts if isinstance(part, ToolCall)],
            [
                ToolCall(call_id="c1", name="f", input='{"a":1}'),
                ToolCall(call_id="c2", name="g", input='{"b":2}'),
                ToolCall(call_id="c3", name="h", input='{"c":3}'),
                ToolCall(call_id="c4", name="k", input='{"d":4}'),
            ],
        )

    async def test_raw_reasoning_text(self) -> None:
        """given a reasoning item with raw text and no encrypted_content, when the model runs
        without and then with reasoningText, then the first drops it entirely and the second keeps
        the text and sends it back as the item content
        """
        thought: Event = {
            "type": "reasoning",
            "id": "rs_1",
            "summary": [],
            "content": [{"type": "reasoning_text", "text": "The user wants Paris."}],
        }
        events = [done(0, thought), done(1, call("c1", "f", "{}")), completed()]

        plain = await drain(model_streaming(events)[0], question())
        self.assertEqual([part for part in plain if isinstance(part, ProviderDataPart)], [])

        model, endpoint = model_streaming(events, reasoning_text=True)
        parts = await drain(model, question())
        kept = [part for part in parts if isinstance(part, ProviderDataPart)]
        self.assertEqual([part.source for part in kept], ["open-responses/p"])
        reply = AssistantMessage(content=(*kept, ToolCall(call_id="c1", name="f", input="{}")))
        await drain(model, ModelRequest(messages=(*question().messages, reply)))
        sent = endpoint.bodies[1]["input"]
        assert isinstance(sent, list)
        self.assertEqual(
            sent[1],
            {
                "type": "reasoning",
                "summary": [],
                "content": [{"type": "reasoning_text", "text": "The user wants Paris."}],
            },
        )

    async def test_own_provider_data_only(self) -> None:
        """given provider data from another provider or another wire format, when this provider
        builds its next request, then only its own reasoning items go back
        """

        def item(source: str, encrypted: str) -> ProviderDataPart:
            reasoning: Event = {"type": "reasoning", "summary": [], "encrypted_content": encrypted}
            data: JsonValue = {"item": reasoning, "text": False, "calls": 0}
            return ProviderDataPart(source=source, data=data)

        model, endpoint = model_streaming([completed()])

        reply = AssistantMessage(
            content=(
                item("open-responses/p", "mine"),
                item("open-responses/other", "theirs"),
                item("messages/p", "another-format"),
                TextPart(text="Hello."),
            )
        )
        await drain(model, ModelRequest(messages=(*question().messages, reply)))

        sent = endpoint.bodies[0]["input"]
        assert isinstance(sent, list)
        self.assertEqual(
            sent[1:],
            [
                {"type": "reasoning", "summary": [], "encrypted_content": "mine"},
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Hello."}],
                },
            ],
        )

    async def test_errors(self) -> None:
        """given an error event, a failed response and a route the server does not serve, when the
        reply is read, then each ends the stream with one error part holding a ProviderError, and
        no finish part
        """
        error_event: Event = {
            "type": "error",
            "error": {
                "type": "server_error",
                "code": "model_overloaded",
                "message": "The model is overloaded.",
            },
        }
        failed: Event = {
            "type": "response.failed",
            "response": {
                "status": "failed",
                "error": {"code": "rate_limit_exceeded", "message": "Slow down."},
            },
        }
        for events in ([error_event, failed], [failed]):
            parts = await drain(model_streaming(events)[0], question())
            self.assertEqual(len(parts), 1)
            assert isinstance(parts[0], ErrorPart), parts
            self.assertIsInstance(parts[0].error, ProviderError)
        [first] = await drain(model_streaming([error_event, failed])[0], question())
        assert isinstance(first, ErrorPart) and isinstance(first.error, ProviderError)
        self.assertEqual(
            (first.error.provider_code, first.error.message),
            ("model_overloaded", "The model is overloaded."),
        )

        unserved_body = json.dumps(
            {
                "error": {
                    "message": "route not supported for this model",
                    "type": "route_not_supported",
                }
            }
        )
        unserved = Endpoint(
            lambda _count: HttpResponse(
                status=422,
                headers={"content-type": "application/json"},
                body=body_of(unserved_body.encode()),
            )
        )
        model = http_provider(base_url=BASE_URL, transport=unserved).responses("chat-model")
        [part] = await drain(model, question())
        assert isinstance(part, ErrorPart) and isinstance(part.error, ProviderError), part
        self.assertEqual(
            (part.error.status, part.error.provider_code, part.error.retryable),
            (422, "route_not_supported", False),
        )
