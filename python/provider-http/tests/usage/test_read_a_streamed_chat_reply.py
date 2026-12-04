# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/read-a-streamed-chat-reply.test.ts
"""Read a streamed chat reply.

User task: read what a chat model call yields, to drive a model without an agent or to know what
the agent sees. Text deltas come as they arrive; tool calls, assembled from their fragments, and
the `finish` part come at the end. Reference: the package README, "Behaviour of
chat(modelId).stream(request)".
"""

from collections.abc import Sequence

from lugos.core import (
    AbortController,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelPort,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    ToolCall,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect, error_of
from ..support.chat import DONE, INFERENCE_URL, Answer, Endpoint, choice, event, question

REQUEST = question("Hello?")


def model_streaming(body: str | Sequence[bytes]) -> ModelPort:
    """Return a chat model whose endpoint streams `body`, a server-sent event stream, as it is."""
    endpoint = Endpoint(lambda _request: Answer(body=body))
    return http_provider(base_url=INFERENCE_URL, transport=endpoint).chat("m")


async def drain(body: str | Sequence[bytes]) -> list[ModelStreamPart]:
    """Return every part of a model call over an endpoint streaming `body`."""
    return await collect(model_streaming(body).stream(REQUEST, AbortController().signal))


def stop(usage: ReportedUsage | None = None, raw: str = "stop") -> FinishPart:
    """Return a finish part with a `stop` reason."""
    return FinishPart(finish_reason=FinishReason(unified="stop", raw=raw), usage=usage)


def with_usage(value: dict[str, JsonValue], usage: JsonValue) -> JsonValue:
    """Return a chunk with `usage` added."""
    return {**value, "usage": usage}


class ReadAStreamedChatReplyTest(OfflineAsyncTestCase):
    """Read a streamed chat reply."""

    async def test_usage(self) -> None:
        """given text deltas, an empty delta and usage reported in each chunk, or in a final chunk
        with no choices after the finish reason as stream_options.include_usage asks, when the
        reply is read, then the text comes out as it arrives and the finish part carries the last
        usage reported
        """
        parts = await drain(
            event(
                with_usage(choice({"content": "Hel"}), {"prompt_tokens": 9, "completion_tokens": 1})
            )
            + event(with_usage(choice({"content": ""}), None))
            + event(
                with_usage(choice({"content": "lo."}), {"prompt_tokens": 9, "completion_tokens": 2})
            )
            + event(with_usage(choice({}, "stop"), {"prompt_tokens": 9, "completion_tokens": 3}))
            + DONE
        )
        self.assertEqual(
            parts,
            [
                TextDeltaPart(delta="Hel"),
                TextDeltaPart(delta="lo."),
                stop(ReportedUsage(input_tokens=9, output_tokens=3)),
            ],
        )

        # Usage in a final chunk with no choices, after the finish reason: that chunk is read.
        final_chunk = await drain(
            event(choice({"content": "Hello."}))
            + event(with_usage(choice({}, "stop"), None))
            + event({"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 2}})
            + DONE
        )
        self.assertEqual(
            final_chunk,
            [TextDeltaPart(delta="Hello."), stop(ReportedUsage(input_tokens=12, output_tokens=2))],
        )

    async def test_network_chunks(self) -> None:
        """given a body that arrives in network chunks splitting an event mid-line and an accented
        character in two, when the reply is read, then the text delta comes out intact
        """
        data = (
            event(choice({"content": "Café prêt."})) + event(choice({}, "stop")) + DONE
        ).encode()
        split = data.index(0xC3) + 1  # inside the two bytes of "é"
        parts = await drain([data[:split], data[split:]])
        self.assertEqual(parts[0], TextDeltaPart(delta="Café prêt."))

    async def test_parallel_tool_calls(self) -> None:
        """given two tool calls in parallel whose fragments are keyed by index, when the reply is
        read, then two complete tool-call parts come out, in index order, before finish
        """

        def call(index: int, fragment: dict[str, JsonValue]) -> str:
            return event(choice({"tool_calls": [{"index": index, **fragment}]}))

        parts = await drain(
            # The second tool call's first fragment arrives before the first one's.
            call(
                1,
                {
                    "id": "c2",
                    "type": "function",
                    "function": {"name": "time", "arguments": '{"tz"'},
                },
            )
            + call(
                0,
                {"id": "c1", "type": "function", "function": {"name": "weather", "arguments": ""}},
            )
            + call(0, {"function": {"arguments": '{"city":'}})
            + call(1, {"function": {"arguments": ':"CET"}'}})
            + call(0, {"function": {"arguments": '"Paris"}'}})
            + event(choice({}, "tool_calls"))
            + DONE
        )
        self.assertEqual(
            parts,
            [
                ToolCall(call_id="c1", name="weather", input='{"city":"Paris"}'),
                ToolCall(call_id="c2", name="time", input='{"tz":"CET"}'),
                FinishPart(finish_reason=FinishReason(unified="tool-calls", raw="tool_calls")),
            ],
        )

    async def test_fragments_without_index(self) -> None:
        """given a server that sends tool-call fragments without index, when the reply is read,
        then each new id starts a new tool call and a fragment without id continues the last one
        """

        def calls(*fragments: JsonValue) -> str:
            return event(choice({"tool_calls": list(fragments)}))

        parts = await drain(
            calls({"id": "a", "function": {"name": "f", "arguments": '{"q":1}'}})
            + calls({"id": "b", "function": {"name": "g", "arguments": '{"q":'}})
            + calls({"function": {"arguments": "2}"}})
            + calls(
                {"id": "c", "function": {"name": "h", "arguments": "{}"}},
                {"id": "d", "function": {"name": "k", "arguments": "["}},
                {"function": {"arguments": "]"}},
            )
            + event(choice({}, "tool_calls"))
            + DONE
        )
        self.assertEqual(
            [part for part in parts if isinstance(part, ToolCall)],
            [
                ToolCall(call_id="a", name="f", input='{"q":1}'),
                ToolCall(call_id="b", name="g", input='{"q":2}'),
                ToolCall(call_id="c", name="h", input="{}"),
                ToolCall(call_id="d", name="k", input="[]"),
            ],
        )

    async def test_finish_reasons(self) -> None:
        """given each finish_reason a server sends, when the reply is read, then finish holds the
        unified reason and the raw one
        """
        cases = [
            FinishReason(unified="stop", raw="stop"),
            FinishReason(unified="length", raw="length"),
            FinishReason(unified="content-filter", raw="content_filter"),
            FinishReason(unified="tool-calls", raw="tool_calls"),
            FinishReason(unified="tool-calls", raw="function_call"),
            FinishReason(unified="error", raw="error"),
            FinishReason(unified="other", raw="eos"),
        ]
        for reason in cases:
            assert reason.raw is not None
            parts = await drain(event(choice({}, reason.raw)) + DONE)
            self.assertEqual(parts, [FinishPart(finish_reason=reason)])

    async def test_cut_stream(self) -> None:
        """given a stream cut before [DONE] and before any finish reason, when the reply is read,
        then the unfinished tool call is passed through unmodified and finish is interrupted, which
        the agent does not take as an answer
        """
        cut = event(
            choice(
                {
                    "tool_calls": [
                        {"index": 0, "id": "c", "function": {"name": "f", "arguments": '{"a'}}
                    ]
                }
            )
        )
        self.assertEqual(
            await drain(cut),
            [
                ToolCall(call_id="c", name="f", input='{"a'),
                FinishPart(finish_reason=FinishReason(unified="interrupted")),
            ],
        )

        # [DONE] without a finish reason is a finished reply of unknown kind; a finish reason
        # without [DONE] is kept.
        self.assertEqual(
            await drain(event(choice({"content": "Hi"})) + DONE),
            [TextDeltaPart(delta="Hi"), FinishPart(finish_reason=FinishReason(unified="other"))],
        )
        finished = event(with_usage(choice({}, "length"), {"prompt_tokens": 3}))
        self.assertEqual(
            await drain(finished),
            [
                FinishPart(
                    finish_reason=FinishReason(unified="length", raw="length"),
                    usage=ReportedUsage(input_tokens=3),
                )
            ],
        )

    async def test_errors_in_stream(self) -> None:
        """given an error envelope or data that is not JSON inside a 200 stream, when the reply is
        read, then the stream ends with one error part holding a ProviderError, and no finish part
        """
        envelope = event({"error": {"message": "overloaded", "type": "server_error", "code": None}})
        parts = await drain(event(choice({"content": "Hel"})) + envelope + DONE)
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[0], TextDeltaPart(delta="Hel"))
        failure = error_of(parts[1])
        assert isinstance(failure, ProviderError)
        self.assertEqual(
            (
                failure.status,
                failure.code,
                failure.provider_code,
                failure.message,
                failure.retryable,
            ),
            (200, "provider_error", "server_error", "overloaded", False),
        )

        invalid = await drain("data: {not json\n\n")
        self.assertEqual(len(invalid), 1)
        self.assertIsInstance(error_of(invalid[0]), ProviderError)
