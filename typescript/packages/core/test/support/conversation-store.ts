// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A minimal in-memory conversation store for core tests, which may not import @lugos/testing.
import type { ConversationExchange, ConversationStore } from '../../src/index.ts'

export type StoreCall =
  | { readonly method: 'load'; readonly id: string; readonly query: { readonly last: number } }
  | { readonly method: 'append'; readonly id: string; readonly exchange: ConversationExchange }

export type StoreDouble = ConversationStore & {
  readonly calls: StoreCall[]
  readonly exchanges: Map<string, ConversationExchange[]>
}

/**
 * A store double that records its calls in `calls` (or in the shared `log`). `beforeAppend` runs
 * once an append started and is awaited before the exchange is stored; `fail` makes a method reject.
 */
export function conversationStore(
  options: {
    readonly log?: string[]
    readonly beforeAppend?: () => Promise<void>
    readonly fail?: 'load' | 'append'
  } = {},
): StoreDouble {
  const calls: StoreCall[] = []
  const exchanges = new Map<string, ConversationExchange[]>()
  return {
    calls,
    exchanges,
    async load(id, query) {
      calls.push({ method: 'load', id, query })
      options.log?.push('load')
      if (options.fail === 'load') throw new Error('the store is down')
      return (exchanges.get(id) ?? []).slice(-query.last)
    },
    async append(id, exchange) {
      calls.push({ method: 'append', id, exchange })
      options.log?.push('append')
      if (options.fail === 'append') throw new Error('the store is down')
      await options.beforeAppend?.()
      exchanges.set(id, [...(exchanges.get(id) ?? []), exchange])
    },
  }
}
