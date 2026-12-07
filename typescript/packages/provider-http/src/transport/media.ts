// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The embedding and transcription ports: one JSON or multipart request each, answered in JSON.
import type { EmbeddingPort, TranscriptionPort } from '@lugos/core'
import { embeddingBody, embeddingResponseOf } from '../mapping/embedding.ts'
import { ProviderError } from '../mapping/errors.ts'
import { transcriptionForm, transcriptionResponseOf } from '../mapping/transcription.ts'
import { postForJson, type Transport } from './http.ts'

/** An EmbeddingPort for `modelId`, identified as `id`. `embed` rejects with a ProviderError. */
export function embeddingModel(transport: Transport, id: string, modelId: string): EmbeddingPort {
  return {
    id,
    async embed(request) {
      const { signal } = request
      signal.throwIfAborted()
      const body = JSON.stringify(embeddingBody(modelId, request))
      const { status, value } = await postForJson(transport, '/embeddings', body, signal)
      const response = embeddingResponseOf(status, value, request.values.length)
      if (response instanceof ProviderError) throw response
      return response
    },
  }
}

/** A TranscriptionPort for `modelId`, identified as `id`. `transcribe` rejects with ProviderError. */
export function transcriptionModel(
  transport: Transport,
  id: string,
  modelId: string,
): TranscriptionPort {
  return {
    id,
    async transcribe({ signal, ...request }) {
      signal.throwIfAborted()
      const form = transcriptionForm(modelId, request)
      const { status, value } = await postForJson(transport, '/audio/transcriptions', form, signal)
      const response = transcriptionResponseOf(status, value)
      if (response instanceof ProviderError) throw response
      return response
    },
  }
}
