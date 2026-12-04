# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/transcribe-a-voice-message.test.ts
"""Transcribe a voice message.

Task: answer a voice message: a `TranscriptionPort` adapter turns the audio into text, which the
application passes to the agent as the user's input. The adapter is written here; a real one calls
a speech-to-text service the application chose.
Guide: packages/core/README.md, API surface, ports (`TranscriptionPort`).
The core only declares this port and never calls it: the test shows the types an adapter
implements and how the application feeds its output to a run.
"""

from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    TextPart,
    TranscriptionPort,
    TranscriptionRequest,
    TranscriptionResponse,
    TranscriptionSegment,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedTranscriber:
    """A transcription adapter that recognises one recording, as a scripted test double."""

    id = "test:speech"

    def __init__(self, segments: Sequence[TranscriptionSegment]) -> None:
        """Keep the segments it recognises."""
        self.segments = tuple(segments)

    async def transcribe(
        self, request: TranscriptionRequest, signal: AbortSignal
    ) -> TranscriptionResponse:
        """Return the segments' text joined by spaces, in English."""
        text = " ".join(segment.text for segment in self.segments)
        return TranscriptionResponse(text=text, segments=self.segments, language="en")


class ScriptedModel:
    """A model port that records each request and answers with one short text."""

    id = "test:scripted"

    def __init__(self) -> None:
        """Start with no request."""
        self.requests: list[ModelRequest] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Record the request, then yield the reply."""
        self.requests.append(request)
        yield TextDeltaPart(delta="It ships Thursday.")
        yield FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=12, output_tokens=4),
        )


class TranscribeAVoiceMessageTest(OfflineAsyncTestCase):
    """Transcribe a voice message."""

    async def test_transcript_as_user_input(self) -> None:
        """given a voice message and a transcription adapter, when the application transcribes it
        and runs the agent on the text, then the model receives the transcript as user input
        """
        port: TranscriptionPort = ScriptedTranscriber(
            [
                TranscriptionSegment(start=0, end=1.4, text="Where is"),
                TranscriptionSegment(start=1.4, end=2.9, text="my order A-1001?"),
            ]
        )
        model = ScriptedModel()
        agent = define_agent(name="voice", model=model, budget=Budget(max_steps=1))
        audio = bytes([0x52, 0x49, 0x46, 0x46])  # the first bytes of a WAV file

        transcript = await port.transcribe(
            TranscriptionRequest(audio=audio, media_type="audio/wav", language="en"),
            AbortController().signal,
        )
        result = await agent.run(transcript.text).result

        self.assertEqual(
            model.requests[0].messages,
            (UserMessage(content=(TextPart(text="Where is my order A-1001?"),)),),
        )
        self.assertEqual(result.output, "It ships Thursday.")
