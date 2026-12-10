# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/core/test/usage/send-an-image-or-a-pdf-to-a-model.test.ts once the pin moves
# (ADR 0026 §7).
"""Send an image or a PDF to a model.

Task: ask a model about an image and a PDF: the run input is a list of parts, text, image parts
and file parts, inline as base64 or by an https URL that the provider fetches (lugos never
fetches it). A faulty part is refused before any model call. The input-token bound counts each
media part as `budget.media_tokens`, `MEDIA_TOKENS` by default: an estimate.

The model is a `ModelPort` written here, which records each request; a real application passes
a provider adapter, which maps the parts to its wire format.
"""

from collections.abc import AsyncIterator

from lugos.core import (
    MEDIA_TOKENS,
    AbortSignal,
    Budget,
    ContentPart,
    FilePart,
    FinishPart,
    FinishReason,
    ImagePart,
    LugosConfigError,
    ModelRequest,
    ModelStreamPart,
    RunInput,
    TextDeltaPart,
    TextPart,
    UserMessage,
    define_agent,
    message_to_json,
    request_byte_length,
)
from lugos.testing import OfflineAsyncTestCase


class RecordingModel:
    """A model port that answers every model call with the same text, recording each request."""

    def __init__(self, answer: str) -> None:
        """Keep the answer."""
        self.id = "test:recording"
        self.requests: list[ModelRequest] = []
        self._answer = answer

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Record the request, then answer."""
        self.requests.append(request)
        yield TextDeltaPart(delta=self._answer)
        yield FinishPart(finish_reason=FinishReason(unified="stop"))


# A real 1x1 PNG: `data` is padded base64, without a `data:` prefix.
chart = ImagePart(
    media_type="image/png",
    data="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
)
# A PDF by URL: the provider fetches it, so the URL persists in checkpoints and conversations.
report = FilePart(
    media_type="application/pdf",
    filename="report.pdf",
    url="https://files.example.test/report.pdf",
)


class SendAnImageOrAPdfToAModelTest(OfflineAsyncTestCase):
    """Images and PDFs in the run input."""

    async def test_parts_in_order(self) -> None:
        """given a run input of a text part, an inline PNG and a PDF by URL, when the agent runs,
        then the model request holds the parts in order and the run ends; a faulty part throws
        LugosConfigError naming its index and rule, before any model call
        """
        model = RecordingModel("Sales rise; the report agrees.")
        agent = define_agent(name="analyst", model=model, budget=Budget(max_steps=1))
        input: list[ContentPart] = [
            TextPart(text="Does the chart match the report?"),
            chart,
            report,
        ]

        result = await agent.run(input).result

        self.assertEqual(result.output, "Sales rise; the report agrees.")
        self.assertEqual(model.requests[0].messages, (UserMessage(content=tuple(input)),))
        # Its JSON form is the reference's: each part has its `type`, and `media_type` is
        # `mediaType`.
        self.assertEqual(
            message_to_json(model.requests[0].messages[0])["content"],
            [
                {"type": "text", "text": "Does the chart match the report?"},
                {"type": "image", "mediaType": "image/png", "data": chart.data},
                {
                    "type": "file",
                    "mediaType": "application/pdf",
                    "filename": "report.pdf",
                    "url": "https://files.example.test/report.pdf",
                },
            ],
        )
        # A string input is still one text part; a list of parts is kept as a tuple.
        kept: RunInput = tuple(input)
        self.assertIsInstance(kept, tuple)

        # What a user meets most: a URL that is not https, or a part the types let through.
        plain = ImagePart(media_type="image/png", url="http://example.test/a.png")
        both = ImagePart(media_type="image/png", data="AAAA", url="https://example.test/a.png")
        for part, rule in (
            (plain, "run input part 1: url must be an absolute https: URL"),
            (both, "run input part 1: a part holds exactly one of data and url, not both"),
        ):
            before = len(model.requests)
            with self.assertRaises(LugosConfigError) as refused:
                agent.run([TextPart(text="Look."), part])
            self.assertEqual(refused.exception.code, "config_invalid")
            self.assertIn(rule, str(refused.exception))
            self.assertEqual(len(model.requests), before)

    async def test_media_tokens(self) -> None:
        """given maxInputTokens 5,000 and an inline image, when the bound is counted, then the
        image counts MEDIA_TOKENS (2,000) or the budget’s mediaTokens, not the length of its
        base64, and a run whose estimate passes the limit stops with budget before any model
        call
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        request = ModelRequest(messages=(UserMessage(content=(chart,)),))
        bare = ModelRequest(messages=(UserMessage(content=(ImagePart(media_type="image/png"),)),))
        text = request_byte_length(bare, media_tokens=0)

        self.assertEqual(MEDIA_TOKENS, 2000)
        self.assertEqual(request_byte_length(request), text + MEDIA_TOKENS)
        self.assertEqual(request_byte_length(request, media_tokens=6000), text + 6000)

        fits = RecordingModel("A single pixel.")
        agent = define_agent(
            name="viewer", model=fits, budget=Budget(max_steps=1, max_input_tokens=5000)
        )
        self.assertEqual((await agent.run([chart]).result).stop_reason, "end")

        heavy = RecordingModel("never sent")
        strict = define_agent(
            name="viewer",
            model=heavy,
            budget=Budget(max_steps=1, max_input_tokens=5000, media_tokens=6000),
        )
        self.assertEqual((await strict.run([chart]).result).stop_reason, "budget")
        self.assertEqual(heavy.requests, [])
