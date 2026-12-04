# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The transcription port."""

from dataclasses import dataclass
from typing import Protocol

from .abort import AbortSignal


@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionRequest:
    """The audio to transcribe, its media type and its language, if known."""

    audio: bytes
    media_type: str
    language: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionSegment:
    """A timed piece of a transcript, in seconds."""

    start: float
    end: float
    text: str


@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionResponse:
    """The transcript, its timed segments, and its language when the model reports it."""

    text: str
    segments: tuple[TranscriptionSegment, ...] = ()
    language: str | None = None


class TranscriptionPort(Protocol):
    """A speech-to-text model, implemented by an adapter."""

    @property
    def id(self) -> str:
        """`provider:model`."""
        ...

    async def transcribe(
        self, request: TranscriptionRequest, signal: AbortSignal
    ) -> TranscriptionResponse:
        """Transcribe the audio; once `signal` fires, raise its reason, unwrapped."""
        ...
