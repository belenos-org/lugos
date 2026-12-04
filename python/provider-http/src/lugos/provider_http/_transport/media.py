# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The embedding and transcription ports: one JSON or multipart request each, answered in JSON."""

from lugos.core import (
    AbortSignal,
    EmbeddingRequest,
    EmbeddingResponse,
    TranscriptionRequest,
    TranscriptionResponse,
)

from .._mapping.embedding import embedding_body, embedding_response_of
from .._mapping.errors import ProviderError
from .._mapping.request import json_text
from .._mapping.transcription import (
    file_name_of,
    transcription_fields,
    transcription_response_of,
)
from .http import Transport, post_for_json
from .multipart import FormFile, multipart_form


class EmbeddingModel:
    """An embedding port for `model_id`, identified as `id`; `embed` raises a ProviderError."""

    def __init__(self, transport: Transport, id: str, model_id: str) -> None:
        """Keep the transport and the model."""
        self.id, self._transport, self._model_id = id, transport, model_id

    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Embed the values, in input order."""
        signal.throw_if_aborted()
        body = json_text(embedding_body(self._model_id, request)).encode()
        status, value = await post_for_json(self._transport, "/embeddings", body, signal)
        response = embedding_response_of(status, value, len(request.values))
        if isinstance(response, ProviderError):
            raise response
        return response


class TranscriptionModel:
    """Transcription port for `model_id`, identified as `id`; `transcribe` raises ProviderError."""

    def __init__(self, transport: Transport, id: str, model_id: str) -> None:
        """Keep the transport and the model."""
        self.id, self._transport, self._model_id = id, transport, model_id

    async def transcribe(
        self, request: TranscriptionRequest, signal: AbortSignal
    ) -> TranscriptionResponse:
        """Transcribe the audio, sent as a multipart form."""
        signal.throw_if_aborted()
        media_type = request.media_type
        file = FormFile(content=request.audio, filename=file_name_of(media_type), type=media_type)
        fields = transcription_fields(self._model_id, request)
        form = multipart_form([("file", file), *fields])
        status, value = await post_for_json(self._transport, "/audio/transcriptions", form, signal)
        response = transcription_response_of(status, value)
        if isinstance(response, ProviderError):
            raise response
        return response
