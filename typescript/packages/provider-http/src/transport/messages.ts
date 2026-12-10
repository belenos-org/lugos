// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Messages ModelPort (ADR 0012, section 3): one streamed `POST /messages` request, with the
// pinned `anthropic-version`, read as server-sent events.
import type { ModelPort } from '@lugos/core'
import { MESSAGES_RESERVED, MESSAGES_VERSION, messagesBody } from '../mapping/messages-request.ts'
import {
  endOfMessages,
  type MessagesState,
  messagesFinished,
  messagesState,
  readMessagesEvent,
} from '../mapping/messages-stream.ts'
import type { Transport } from './http.ts'
import { type EventFold, streamParts } from './sse.ts'

/**
 * A ModelPort for `modelId`, identified as `id`, whose provider data has `source`
 * (`messages/<name>`) and whose replies are at most `maxTokens` long. Nothing is sent before
 * iteration starts.
 */
export function messagesModel(
  transport: Transport,
  id: string,
  modelId: string,
  source: string,
  maxTokens: number,
): ModelPort {
  const events: EventFold<MessagesState> = {
    initial: messagesState(source),
    read: readMessagesEvent,
    finished: messagesFinished,
    end: endOfMessages,
  }
  // The version is the wire format, not a credential: it is set after the caller's headers.
  const versioned = { ...transport, own: { 'anthropic-version': MESSAGES_VERSION } }
  return {
    id,
    stream: (request) =>
      streamParts(
        versioned,
        '/messages',
        () => ({
          fields: messagesBody(modelId, request, source, maxTokens),
          reserved: MESSAGES_RESERVED,
        }),
        request.signal,
        events,
      ),
  }
}
