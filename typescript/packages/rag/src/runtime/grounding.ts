// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The grounding guard (ADR 0006, section 8): a reply that cites a passage not retrieved in this
// run is discarded with guidance, including its tool calls, and the model tries again.
import type { AssistantMessage, Middleware } from '@lugos/core'
import { groundingFeedback, retrievedIds, ungrounded } from '../domain/grounding.ts'

export type GroundedCitationsOptions = {
  /** The passage ids a reply cites: the application decides where its citations live. */
  readonly cited: (reply: AssistantMessage) => readonly string[]
  /** The name of the retrieval tool whose results ground citations; `search` by default. */
  readonly tool?: string
  /** The guidance sent to the model, from the distinct ungrounded ids in citation order. */
  readonly feedback?: (ids: readonly string[]) => string
}

/**
 * A middleware whose `afterModel` hook guides the model when the reply cites a passage id that
 * no earlier result of `tool` in this run returned. A citation in the same reply as its search is
 * not grounded yet, and a truncated result retrieves nothing. It checks grounding only: which
 * reply means abstaining is the application's rule.
 */
export function groundedCitations(options: GroundedCitationsOptions): Middleware {
  const { cited, tool = 'search', feedback } = options
  return {
    afterModel(ctx, reply) {
      const ids = ungrounded(cited(reply), retrievedIds(ctx.messages, tool))
      if (ids.length === 0) return { kind: 'proceed' }
      return { kind: 'guide', feedback: feedback?.(ids) ?? groundingFeedback(ids, tool) }
    },
  }
}
