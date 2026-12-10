// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The chat ModelPort: one streamed chat-completions request, read as server-sent events.
import type { ModelPort } from '@lugos/core'
import { CHAT_RESERVED, chatBody, type MaxTokensField } from '../mapping/request.ts'
import { type ChunkState, endOfStream, initialChunkState, readEvent } from '../mapping/stream.ts'
import type { Transport } from './http.ts'
import { type EventFold, streamParts } from './sse.ts'

const chunks: EventFold<ChunkState> = {
  initial: initialChunkState,
  read: readEvent,
  finished: (state) => state.done,
  end: endOfStream,
}

/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export function chatModel(
  transport: Transport,
  id: string,
  modelId: string,
  maxTokensField: MaxTokensField,
): ModelPort {
  return {
    id,
    stream: (request) =>
      streamParts(
        transport,
        '/chat/completions',
        () => ({ fields: chatBody(modelId, request, maxTokensField), reserved: CHAT_RESERVED }),
        request.signal,
        chunks,
      ),
  }
}
