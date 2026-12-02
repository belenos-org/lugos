// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Open Responses ModelPort (ADR 0011, section 1): one streamed `POST /responses` request,
// stateless, read as server-sent events.
import type { ModelPort } from '@lugos/core'
import { responsesBody } from '../mapping/responses-request.ts'
import {
  endOfResponses,
  initialResponsesState,
  type ResponsesState,
  readResponsesEvent,
  responsesFinished,
} from '../mapping/responses-stream.ts'
import type { Transport } from './http.ts'
import { type EventFold, streamParts } from './sse.ts'

const responseEvents: EventFold<ResponsesState> = {
  initial: initialResponsesState,
  read: readResponsesEvent,
  finished: responsesFinished,
  end: endOfResponses,
}

/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export function responsesModel(transport: Transport, id: string, modelId: string): ModelPort {
  return {
    id,
    stream: (request) =>
      streamParts(
        transport,
        '/responses',
        JSON.stringify(responsesBody(modelId, request)),
        request.signal,
        responseEvents,
      ),
  }
}
