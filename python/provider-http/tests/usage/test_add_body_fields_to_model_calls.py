# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/add-body-fields-to-model-calls.test.ts
"""Add body fields to model calls.

User task: add fields of your own to the body of every model call, such as `metadata`,
`safety_identifier`, `prompt_cache_key`, an `include` list or a Messages `output_config`. The
`body` option, on the provider and per model, is an object or a callback resolved at every
attempt; the model's fields win, shallowly. Fields the model sets itself are reserved and refused.
Reference: the package README, "Body fields and caller identity".
"""

import json
from collections.abc import Mapping
from dataclasses import replace

from lugos.core import (
    AbortController,
    AbortSignal,
    ErrorPart,
    JsonFormat,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TextPart,
    UserMessage,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.credentials import Endpoint

BASE_URL = "https://inference.example.com/v1"
QUESTION = ModelRequest(messages=(UserMessage(content=(TextPart(text="Hi"),)),))


async def drain(model: ModelPort, request: ModelRequest = QUESTION) -> list[ModelStreamPart]:
    """Return the parts of one model call."""
    return await collect(model.stream(request, AbortController().signal))


async def no_wait(_ms: float, _signal: AbortSignal) -> None:
    """Return at once instead of waiting before a retry."""


def fields(endpoint: Endpoint, name: str) -> list[JsonValue]:
    """Return the body field `name` of each request."""
    return [sent.field(name) for sent in endpoint.sent]


class AddBodyFieldsToModelCallsTest(OfflineAsyncTestCase):
    """Add body fields to model calls."""

    async def test_merged_at_every_attempt(self) -> None:
        """given body fields on the provider and a body callback on the model, when chat, Open
        Responses and Messages model calls run, then each body holds both, the model’s fields win
        shallowly, and the callback is read at every attempt
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        endpoint = Endpoint([503])
        reads: list[None] = []
        provider = http_provider(
            base_url=BASE_URL,
            transport=endpoint,
            sleep=no_wait,
            body={
                "safety_identifier": "application",
                "metadata": {"app": "desk", "team": "support"},
            },
        )

        def per_model(_signal: AbortSignal) -> Mapping[str, JsonValue]:
            reads.append(None)
            return {
                "safety_identifier": f"hashed-user-{len(reads)}",
                "metadata": {"app": "desk-v2"},
            }

        await drain(provider.chat("m", body=per_model))  # a 503, then a retry
        await drain(provider.responses("m", body=per_model))
        await drain(provider.messages("m", max_tokens=100, body=per_model))

        self.assertEqual(len(reads), 4)
        self.assertEqual(
            [[sent.field("safety_identifier"), sent.field("metadata")] for sent in endpoint.sent],
            [[f"hashed-user-{n}", {"app": "desk-v2"}] for n in range(1, 5)],
        )
        self.assertEqual(
            [endpoint.sent[0].field("model"), endpoint.sent[0].field("stream")], ["m", True]
        )

    async def test_failing_callback(self) -> None:
        """given a body callback that throws, when a model call runs, then it fails with
        credentials_unavailable and sends nothing
        """
        endpoint = Endpoint()

        def down(_signal: AbortSignal) -> Mapping[str, JsonValue]:
            raise RuntimeError("identity service down")

        model = http_provider(base_url=BASE_URL, transport=endpoint).chat("m", body=down)

        part = (await drain(model))[0]

        assert isinstance(part, ErrorPart), part
        self.assertIs(part.request_sent, False)
        assert isinstance(part.error, ProviderError), part.error
        self.assertEqual(
            (part.error.code, part.error.retryable), ("credentials_unavailable", False)
        )
        self.assertEqual(endpoint.sent, [])

    async def test_reserved(self) -> None:
        """given a static body that sets a field the model sets itself, when the model is built,
        then it throws LugosConfigError naming the field; a callback returning one ends the model
        call with an error part naming the field, nothing sent
        """
        with self.assertRaisesRegex(LugosConfigError, r"\bmodel\b"):
            http_provider(base_url=BASE_URL, body={"model": "other"}).chat("m")
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL).responses("m", body={"store": True})
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL).messages("m", max_tokens=10, body={"top_k": 5})
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL, body=json.loads('"metadata=1"')).chat("m")

        endpoint = Endpoint()
        model = http_provider(base_url=BASE_URL, transport=endpoint).chat(
            "m", body=lambda _signal: {"stream": False}
        )
        part = (await drain(model))[0]
        assert isinstance(part, ErrorPart), part
        self.assertIs(part.request_sent, False)
        self.assertIsInstance(part.error, LugosConfigError)
        self.assertIn("stream", str(part.error))
        self.assertEqual(endpoint.sent, [])

    async def test_other_format_field(self) -> None:
        """given a field reserved by one wire format only, when the other format sends it, then it
        goes through
        """
        endpoint = Endpoint()
        provider = http_provider(base_url=BASE_URL, transport=endpoint)

        await drain(provider.chat("m", body={"store": True}))
        await drain(
            provider.responses("m", body={"stream_options": {"include_obfuscation": False}})
        )
        await drain(
            provider.messages("m", max_tokens=10, body={"metadata": {"user_id": "hashed-user"}})
        )

        self.assertEqual(endpoint.sent[0].field("store"), True)
        self.assertEqual(endpoint.sent[1].field("stream_options"), {"include_obfuscation": False})
        self.assertEqual(endpoint.sent[2].field("metadata"), {"user_id": "hashed-user"})

    async def test_output_config(self) -> None:
        """given a Messages model with body output_config effort, when a model call asks for a JSON
        response, then the effort is kept and lugos adds the format; a body setting
        output_config.format is refused
        """
        endpoint = Endpoint()
        schema: dict[str, JsonValue] = {"type": "object"}
        model = http_provider(base_url=BASE_URL, transport=endpoint).messages(
            "m", max_tokens=100, body={"output_config": {"effort": "high"}}
        )

        await drain(model, replace(QUESTION, response_format=JsonFormat(schema=schema)))
        await drain(model)

        self.assertEqual(
            fields(endpoint, "output_config"),
            [
                {"effort": "high", "format": {"type": "json_schema", "schema": schema}},
                {"effort": "high"},
            ],
        )
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL).messages(
                "m",
                max_tokens=100,
                body={"output_config": {"format": {"type": "json_schema", "schema": schema}}},
            )
