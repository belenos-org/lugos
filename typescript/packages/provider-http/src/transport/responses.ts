// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Open Responses ModelPort (ADR 0011, section 1): one streamed `POST /responses` request,
// stateless, read as server-sent events.
import type { ModelPort } from '@lugos/core'
import { RESPONSES_RESERVED, responsesBody } from '../mapping/responses-request.ts'
import {
  endOfResponses,
  type ResponsesState,
  readResponsesEvent,
  responsesFinished,
  responsesState,
} from '../mapping/responses-stream.ts'
import type { Transport } from './http.ts'
import { type EventFold, streamParts } from './sse.ts'

/**
 * A ModelPort for `modelId`, identified as `id`, whose provider data has `source`
 * (`open-responses/<name>`). Nothing is sent before iteration starts.
 */
export function responsesModel(
  transport: Transport,
  id: string,
  modelId: string,
  source: string,
  reasoningText: boolean,
): ModelPort {
  const events: EventFold<ResponsesState> = {
    initial: responsesState(source, reasoningText),
    read: readResponsesEvent,
    finished: responsesFinished,
    end: endOfResponses,
  }
  return {
    id,
    stream: (request) =>
      streamParts(
        transport,
        '/responses',
        () => ({
          fields: responsesBody(modelId, request, source, reasoningText),
          reserved: RESPONSES_RESERVED,
        }),
        request.signal,
        events,
      ),
  }
}
