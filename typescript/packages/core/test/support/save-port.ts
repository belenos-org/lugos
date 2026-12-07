// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A save port double for core tests (M5): it records each save with the number of events the
// test consumed before it, and answers `ok`, `lost`, a rejection or a throw at a chosen save.
import type { AgentEvent, JournalEntry, Save, SavePort } from '../../src/index.ts'

export type SaveAnswer = 'ok' | 'lost' | 'reject' | 'throw' | 'never'

export type SavePortDouble = SavePort & {
  /** Each save, with the number of events consumed through `collect` before it was made. */
  readonly saves: { readonly save: Save; readonly yielded: number }[]
  /** Consumes a run's events, counting them for `saves`. */
  collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]>
}

/**
 * `answer` decides each save's answer from the save and its index (`never` leaves it unsettled);
 * `log` gets `save:<point>`, with `:<key>` for a journal entry.
 */
export function savePort(
  options: {
    readonly answer?: (save: Save, index: number) => SaveAnswer
    readonly log?: string[]
    readonly journal?: readonly JournalEntry[]
  } = {},
): SavePortDouble {
  const saves: { readonly save: Save; readonly yielded: number }[] = []
  let yielded = 0
  return {
    journal: options.journal ?? [],
    saves,
    save(save) {
      const answer = options.answer?.(save, saves.length) ?? 'ok'
      saves.push({ save, yielded })
      options.log?.push(`save:${save.point}${'entry' in save ? `:${save.entry.key}` : ''}`)
      if (answer === 'throw') throw new Error('the run store is down')
      if (answer === 'reject') return Promise.reject(new Error('the run store is down'))
      if (answer === 'never') return new Promise(() => {})
      return Promise.resolve({ kind: answer })
    },
    async collect(events) {
      const seen: AgentEvent[] = []
      for await (const event of events) {
        seen.push(event)
        yielded++
      }
      return seen
    },
  }
}
