// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { ConversationExchange } from '../domain/run-state.ts'

/**
 * Stores conversations as exchanges, so that a loaded history always starts with a user message.
 * `load` returns the last `last` exchanges in append order, `[]` for an unknown id; ids are
 * isolated from one another, and one `append` stores its exchange whole or not at all. An `append`
 * whose `exchange.runId` the conversation already holds stores nothing and resolves, so that an
 * append repeated after a crash keeps one exchange per run (ADR 0008, section 6).
 */
export interface ConversationStore {
  load(
    conversationId: string,
    query: { readonly last: number },
  ): Promise<readonly ConversationExchange[]>
  append(conversationId: string, exchange: ConversationExchange): Promise<void>
}
