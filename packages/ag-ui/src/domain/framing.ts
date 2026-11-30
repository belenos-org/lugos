// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// SSE framing (ADR 0006, section 4): one event per frame. `JSON.stringify` escapes line breaks,
// so no delta can split a frame.
import type { AGUIEvent } from '@ag-ui/core'

/** One Server-Sent Events frame: `data: `, the event's JSON text, then a blank line. */
export function sseFrame(event: AGUIEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`
}
