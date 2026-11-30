// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// An in-memory ConversationStore for offline tests and examples (ADR 0007, section 3).
import type { ConversationExchange, ConversationStore } from '@lugos/core'

/**
 * A `ConversationStore` held in memory: `load` returns the last `last` exchanges of the id (a
 * positive integer, as the core passes it), in append order, and `[]` for an unknown id. `append`
 * stores nothing when the id already holds an exchange with the same `runId`.
 */
export function memoryConversationStore(): ConversationStore {
  const conversations = new Map<string, ConversationExchange[]>()
  return {
    async load(conversationId, { last }) {
      return (conversations.get(conversationId) ?? []).slice(-last)
    },
    async append(conversationId, exchange) {
      const held = conversations.get(conversationId) ?? []
      if (held.some((stored) => stored.runId === exchange.runId)) return
      conversations.set(conversationId, [...held, exchange])
    },
  }
}
