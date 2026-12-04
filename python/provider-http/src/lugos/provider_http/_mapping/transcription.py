# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `TranscriptionRequest` as multipart form fields, and the verbose_json reply as a transcript."""

import re

from lugos.core import JsonValue, TranscriptionRequest, TranscriptionResponse, TranscriptionSegment

from .errors import ProviderError

_EXTENSIONS = {"mpeg": "mp3", "wave": "wav"}
_SUBTYPE = re.compile(r"^[\w.+-]+/(?:x-)?([\w.+-]+)", re.ASCII)


def file_name_of(media_type: str) -> str:
    """Return the file name sent for `media_type`: `audio.<extension>`.

    Endpoints read the format from the extension: the subtype without `x-`, except `mpeg` (mp3)
    and `wave` (wav).
    """
    found = _SUBTYPE.match(media_type.strip().lower())
    return f"audio.{_EXTENSIONS.get(found[1], found[1])}" if found else "audio"


def transcription_fields(model_id: str, request: TranscriptionRequest) -> list[tuple[str, str]]:
    """Return the text fields sent after the `file` part for `model_id`.

    They are `model`, `language` when set, and `response_format`, always `verbose_json` so that
    segments come back when the endpoint has them.
    """
    language = [] if request.language is None else [("language", request.language)]
    return [("model", model_id), *language, ("response_format", "verbose_json")]


def _segment_of(value: JsonValue) -> TranscriptionSegment | None:
    if not isinstance(value, dict):
        return None
    start, end, text = value.get("start"), value.get("end"), value.get("text")
    numbers = all(isinstance(n, int | float) and not isinstance(n, bool) for n in (start, end))
    if not numbers or not isinstance(text, str):
        return None
    assert isinstance(start, int | float) and isinstance(end, int | float)
    return TranscriptionSegment(start=start, end=end, text=text)


def transcription_response_of(
    status: int, value: JsonValue
) -> TranscriptionResponse | ProviderError:
    """Return the transcript of a 2xx body: `text`, `language` when sent, and each segment.

    A ProviderError without a text or with a malformed segment.
    """

    def invalid(reason: str) -> ProviderError:
        return ProviderError(status=status, message=f"Invalid transcription response: {reason}")

    if not isinstance(value, dict) or not isinstance(text := value.get("text"), str):
        return invalid("no text")
    raw = value.get("segments")
    raw = raw if isinstance(raw, list) else []
    segments = [segment for segment in map(_segment_of, raw) if segment is not None]
    if len(segments) != len(raw):
        return invalid("a segment lacks start, end or text")
    language = value.get("language")
    return TranscriptionResponse(
        text=text,
        segments=tuple(segments),
        language=language if isinstance(language, str) and language != "" else None,
    )
