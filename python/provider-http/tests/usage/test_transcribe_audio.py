# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/transcribe-audio.test.ts
"""Transcribe audio.

User task: turn a recording into text through an audio-transcriptions endpoint
(`POST /audio/transcriptions`). `provider.transcription(model_id)` is a `TranscriptionPort`:
`transcribe` sends the audio as a multipart form and returns the text, the language and the timed
segments; it raises a `ProviderError` when the exchange fails. Reference: the package README,
"Example" and "Behaviour of transcription(modelId).transcribe(request)".
"""

from collections.abc import Mapping

from lugos.core import (
    AbortController,
    AbortSignal,
    JsonValue,
    TranscriptionRequest,
    TranscriptionResponse,
    TranscriptionSegment,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.media import Endpoint, form_parts, header

BASE_URL = "https://inference.example.com/v1"


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


def wav(media_type: str = "audio/wav") -> TranscriptionRequest:
    """Return a one-byte recording of `media_type`, with no language."""
    return TranscriptionRequest(audio=bytes([1]), media_type=media_type)


class TranscribeAudioTest(OfflineAsyncTestCase):
    """Transcribe audio."""

    async def test_multipart_form(self) -> None:
        """given a WAV recording, a language and a model with an x-api-key header, when transcribe
        runs, then a multipart form with file, model, language and verbose_json is sent with that
        header and no Authorization, and the text, the language and each segment come back
        """
        endpoint = Endpoint(
            {
                "task": "transcribe",
                "language": "french",
                "duration": 2,
                "text": "Bonjour. Au revoir.",
                "segments": [
                    {"id": 0, "seek": 0, "start": 0, "end": 1, "text": " Bonjour.", "tokens": [1]},
                    {
                        "id": 1,
                        "seek": 0,
                        "start": 1,
                        "end": 2,
                        "text": " Au revoir.",
                        "tokens": [2],
                    },
                ],
            }
        )

        async def key(_signal: AbortSignal) -> Mapping[str, str]:
            return {"x-api-key": "fake-key"}

        listener = http_provider(
            name="p", base_url=BASE_URL, headers={"Content-Type": "text/plain"}, transport=endpoint
        ).transcription("listener", headers=key)

        transcript = await listener.transcribe(
            TranscriptionRequest(
                audio=b"RIFF fake audio WAVE", media_type="audio/wav", language="fr"
            ),
            signal(),
        )

        self.assertEqual(listener.id, "p:listener")
        self.assertEqual(
            transcript,
            TranscriptionResponse(
                text="Bonjour. Au revoir.",
                language="french",
                segments=(
                    TranscriptionSegment(start=0, end=1, text=" Bonjour."),
                    TranscriptionSegment(start=1, end=2, text=" Au revoir."),
                ),
            ),
        )
        request = endpoint.requests[0]
        self.assertEqual(request.url, f"{BASE_URL}/audio/transcriptions")
        self.assertEqual(header(request, "x-api-key"), "fake-key")
        self.assertIsNone(header(request, "authorization"))
        self.assertRegex(header(request, "content-type") or "", r"^multipart/form-data; boundary=")
        # The file part is typed with the request's media type, as sent on the wire.
        self.assertIn(b'filename="audio.wav"\r\nContent-Type: audio/wav\r\n', request.body)
        self.assertEqual(
            form_parts(request),
            [
                ("file", "audio.wav", b"RIFF fake audio WAVE"),
                ("model", None, b"listener"),
                ("language", None, b"fr"),
                ("response_format", None, b"verbose_json"),
            ],
        )

    async def test_no_language(self) -> None:
        """given a Blob without a language and an endpoint that returns no segments, when
        transcribe runs, then no language is sent and segments is empty
        """
        endpoint = Endpoint({"text": "Hi."})

        transcript = await (
            http_provider(base_url=BASE_URL, transport=endpoint)
            .transcription("t")
            .transcribe(TranscriptionRequest(audio=b"ogg bytes", media_type="audio/ogg"), signal())
        )

        self.assertEqual(transcript, TranscriptionResponse(text="Hi.", segments=()))
        request = endpoint.requests[0]
        self.assertIn(b'filename="audio.ogg"\r\nContent-Type: audio/ogg\r\n', request.body)
        self.assertEqual(
            [name for name, _, _ in form_parts(request)], ["file", "model", "response_format"]
        )

    async def test_file_names(self) -> None:
        """given each media type, when transcribe runs, then the file is named audio.<extension>,
        since endpoints read the format from it
        """
        names: list[str | None] = []
        for media_type in (
            "audio/mpeg",
            "audio/x-wav",
            "audio/wave",
            "audio/webm; codecs=opus",
            "audio/flac",
            "application/octet-stream",
            "nonsense",
        ):
            endpoint = Endpoint({"text": "Bonjour."})
            await (
                http_provider(base_url=BASE_URL, transport=endpoint)
                .transcription("t")
                .transcribe(wav(media_type), signal())
            )
            names.append(form_parts(endpoint.requests[0])[0][1])
        self.assertEqual(
            names,
            [
                "audio.mp3",
                "audio.wav",
                "audio.wav",
                "audio.webm",
                "audio.flac",
                "audio.octet-stream",
                "audio",
            ],
        )

    async def test_failures(self) -> None:
        """given a response without text, with a malformed segment or an HTTP error, and an aborted
        signal, when transcribe runs, then it rejects with a ProviderError, or with the abort reason
        """
        bodies: list[JsonValue] = [
            {"segments": []},
            {"text": "Hi.", "segments": [{"start": 0, "text": "Hi."}]},
            "Hi.",
        ]
        for body in bodies:
            with self.subTest(body=body), self.assertRaises(ProviderError) as raised:
                await (
                    http_provider(base_url=BASE_URL, transport=Endpoint(body))
                    .transcription("t")
                    .transcribe(wav(), signal())
                )
            self.assertEqual(
                (raised.exception.status, raised.exception.code), (200, "provider_error")
            )

        refused = Endpoint(
            {"error": {"message": "unsupported format", "code": "bad_audio"}}, status=400
        )
        with self.assertRaises(ProviderError) as raised:
            await (
                http_provider(base_url=BASE_URL, transport=refused)
                .transcription("t")
                .transcribe(wav(), signal())
            )
        error = raised.exception
        self.assertEqual(
            (error.status, error.provider_code, error.retryable), (400, "bad_audio", False)
        )

        aborted = AbortController()
        reason = RuntimeError("cancelled")
        aborted.abort(reason)
        with self.assertRaises(RuntimeError) as cancelled:
            await (
                http_provider(base_url=BASE_URL, transport=Endpoint({"text": "Bonjour."}))
                .transcription("t")
                .transcribe(wav(), aborted.signal)
            )
        self.assertIs(cancelled.exception, reason)
