# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A request body is the reference's `JSON.stringify` text, numbers and lone surrogates included.

The expected texts were written by `JSON.stringify` in the reference's runtime (Bun), not by the
code under test.
"""

import json
from dataclasses import replace

from lugos.core import (
    AbortController,
    AssistantMessage,
    JsonValue,
    TextPart,
    ToolCall,
    ToolMessage,
    ToolResult,
    UserMessage,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.chat import DONE, INFERENCE_URL, Answer, Endpoint, choice, event, question

NUMBERS: JsonValue = {"n": 1.0, "big": 1e16, "small": 1e-7, "i": 2**60, "f": 0.1, "neg": -1.5e300}
STRINGIFIED = (
    '{"n":1,"big":10000000000000000,"small":1e-7,"i":1152921504606847000,"f":0.1,"neg":-1.5e+300}'
)


async def sent_body(text: str, output: JsonValue) -> bytes:
    """Return the body a chat model call sends for a user text, a tool call and its output."""
    reply = event(choice({"content": "Done."})) + event(choice({}, "stop")) + DONE
    endpoint = Endpoint(lambda _request: Answer(body=reply))
    model = http_provider(base_url=INFERENCE_URL, transport=endpoint).chat("m")
    request = replace(
        question("unused"),
        messages=(
            UserMessage(content=(TextPart(text=text),)),
            AssistantMessage(content=(ToolCall(call_id="c1", name="f", input="{}"),)),
            ToolMessage(content=(ToolResult(call_id="c1", name="f", kind="value", output=output),)),
        ),
    )
    await collect(model.stream(request, AbortController().signal))
    [sent] = endpoint.requests
    return sent.body


class JsonTextTest(OfflineAsyncTestCase):
    """The JSON text of a chat request body."""

    async def test_numbers(self) -> None:
        """Given a tool output holding integral and large floats, an exponent and an integer past
        2**53, when a chat model call sends it, then the tool message content is the output's
        JSON.stringify text
        """
        body = json.loads(await sent_body("q", NUMBERS))
        self.assertEqual(body["messages"][2]["content"], STRINGIFIED)

    async def test_lone_surrogates(self) -> None:
        """Given a user text and a tool output each holding a lone surrogate, when a chat model
        call sends them, then the body is UTF-8 and holds each lone surrogate as a six-character
        escape, as JSON.stringify writes it
        """
        body = await sent_body("x\udc00", {"s": "a\ud800b"})
        text = body.decode("utf-8")
        self.assertIn('{"role":"user","content":"x\\udc00"}', text)
        self.assertIn('"content":"{\\"s\\":\\"a\\\\ud800b\\"}"', text)

    async def test_array_index_keys(self) -> None:
        """Given a tool output whose object keys include array indexes after other keys, when a
        chat model call sends it, then the tool message content puts the index keys first, in
        ascending numeric order, as JSON.stringify does
        """
        output: JsonValue = {"b": 1, "10": 2, "2": 3, "a": [{"1": 0, "0": 1}]}
        body = json.loads(await sent_body("q", output))
        self.assertEqual(body["messages"][2]["content"], '{"2":3,"10":2,"b":1,"a":[{"0":1,"1":0}]}')
