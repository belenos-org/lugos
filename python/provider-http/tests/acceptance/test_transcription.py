# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/transcription.test.ts
"""FR-P8: transcription over hand-written cassettes of the OpenAI-compatible wire format.

Their multipart request bodies are matched by `record_replay` part by part.
"""

import re

from lugos.core import (
    AbortController,
    TranscriptionRequest,
    TranscriptionResponse,
    TranscriptionSegment,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import BASE_URL, cassettes

MODEL_ID = "whisper-large-v3"
AUDIO = b"RIFF fake audio WAVE"


class TranscriptionTest(OfflineAsyncTestCase):
    """httpProvider transcription."""

    async def test_transcribe(self) -> None:
        """FR-P8: given a transcription cassette, when transcribe runs, then a multipart body with
        file, model and language is sent, and the text and the returned segments come out
        """
        transport = cassettes("transcription-segments")
        model = http_provider(
            name="scaleway",
            base_url=BASE_URL,
            api_key=lambda _signal: "test-key",
            transport=transport,
        ).transcription(MODEL_ID)

        response = await model.transcribe(
            TranscriptionRequest(audio=AUDIO, media_type="audio/wav", language="fr"),
            AbortController().signal,
        )

        self.assertEqual(model.id, f"scaleway:{MODEL_ID}")
        self.assertEqual(len(transport.sent), 1)
        self.assertEqual(transport.sent[0].url, f"{BASE_URL}/audio/transcriptions")
        self.assertRegex(
            transport.sent[0].headers.get("content-type", ""),
            re.compile(r"^multipart/form-data; ?boundary="),
        )
        self.assertEqual(
            response,
            TranscriptionResponse(
                text="Bonjour. Comment allez-vous ?",
                segments=(
                    TranscriptionSegment(start=0, end=1.2, text="Bonjour."),
                    TranscriptionSegment(start=1.2, end=3.04, text="Comment allez-vous ?"),
                ),
                language="french",
            ),
        )
