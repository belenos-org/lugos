// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Where provider data goes back in an assistant message (ADR 0012, section 1). The core keeps
// provider-data parts first; each records in its `data` what came before it in the reply
// (`text`: whether text did, `calls`: how many tool calls), and the adapter puts its `item`
// back after those base items: the text block, then the tool calls, in their order.
import type { AssistantMessage } from '@lugos/core'
import { isRecord } from './errors.ts'

/**
 * `base` (the text item, if any, then the tool calls) with the items of `source`'s provider data
 * put back where they stood. `rebuild` returns the item to send, or undefined to skip one whose
 * shape is not this format's. Stable: items placed at the same point keep their order.
 */
export function withProviderData<T>(
  message: AssistantMessage,
  source: string,
  base: { readonly text: readonly T[]; readonly calls: readonly T[] },
  rebuild: (item: Readonly<Record<string, unknown>>) => T | undefined,
): T[] {
  const placed = message.content.flatMap((part) => {
    if (part.type !== 'provider-data' || part.source !== source || !isRecord(part.data)) return []
    const { item, text, calls } = part.data
    const sent = isRecord(item) ? rebuild(item) : undefined
    if (sent === undefined) return []
    const after =
      (text === true ? base.text.length : 0) +
      Math.min(typeof calls === 'number' ? calls : 0, base.calls.length)
    return [{ key: after + 0.5, item: sent }]
  })
  return [...base.text, ...base.calls]
    .map((item, index) => ({ key: index + 1, item }))
    .concat(placed)
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item)
}
