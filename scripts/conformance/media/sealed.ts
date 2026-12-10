// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/sealed.json` (ADR 0026 §5; FR-PMD12): the reference's sealed media store. `clear`
// holds the stored run of `store.ts`, its run record and its conversation's exchanges; `sealed`
// holds what the inner stores hold once `encrypted` has written them under `key` (AES-256, hex,
// a test key the file shows): the state, each journal outcome (an `attached` one's value at
// `journal:<key>` and its parts at `content:<key>`, as one text part holding the JSON text of
// their envelope) and the end sealed in the run record; each exchange's input (the JSON text of
// its envelope) and output in the conversation. A port opens `sealed` with its own `encrypted` to
// `clear`, compared as canonical JSON. `forbidden` lists what `sealed` never holds in clear.
//
// `encrypted` draws a random IV for each value, so the generator seals with a fixed IV per place
// instead (the first 12 bytes of the SHA-256 of `lugos media iv <kind> <id> <field>`), as the
// wave-3 envelopes do; it then checks that the reference's own `encrypted` opens every value to
// `clear`, and that a store the reference seals itself has the same shape, envelope for
// envelope, so a generator that drifted from the library fails.
import { createHash } from 'node:crypto'
import type { ConversationExchange, JournalEntry, JsonValue, RunRecord } from '@lugos/core'
import { encrypted, type KeyRing } from '@lugos/governance'
import { memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import { CONVERSATION, FORBIDDEN, storedRun } from './store.ts'

const SOURCE = 'packages/governance/test/acceptance/media-encrypted.test.ts'
const KID = 'media-2026'
const digest = (label: string) => createHash('sha256').update(label, 'utf8').digest()
const KEY = digest('lugos media sealed key')
const utf8 = new TextEncoder()
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

type Place = { readonly kind: 'run' | 'conversation'; readonly id: string; readonly field: string }

/** The envelope `encrypted` writes for `value` at `place`, with the place's fixed IV. */
async function seal(value: unknown, place: Place) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(KEY), 'AES-GCM', false, [
    'encrypt',
  ])
  const iv = Uint8Array.from(
    digest(`lugos media iv ${place.kind} ${place.id} ${place.field}`).subarray(0, 12),
  )
  const additionalData = utf8.encode(
    JSON.stringify([1, KID, place.kind, null, place.id, place.field]),
  )
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128, additionalData },
    key,
    utf8.encode(JSON.stringify(value)),
  )
  return { v: 1, kid: KID, iv: base64url(iv), ct: base64url(new Uint8Array(ct)) }
}
const sealText = async (value: unknown, place: Place) => JSON.stringify(await seal(value, place))

/** A journal entry as `encrypted` stores it. */
async function sealedEntry(runId: string, entry: JournalEntry) {
  const { outcome } = entry
  const at = (field: string): Place => ({ kind: 'run', id: runId, field })
  const field = `journal:${entry.key}`
  if (outcome === undefined) return entry
  if (outcome.type === 'returned')
    return { ...entry, outcome: { ...outcome, value: await seal(outcome.value, at(field)) } }
  if (outcome.type === 'coded')
    return {
      ...entry,
      outcome: { ...outcome, message: await sealText(outcome.message, at(field)) },
    }
  if (outcome.type === 'attached') {
    const value = await seal(outcome.value, at(field))
    const content = [
      { type: 'text', text: await sealText(outcome.content, at(`content:${entry.key}`)) },
    ]
    return { ...entry, outcome: { ...outcome, value, content } }
  }
  return {
    ...entry,
    outcome: {
      ...outcome,
      error: { ...outcome.error, message: await sealText(outcome.error.message, at(field)) },
    },
  }
}

/** A run record as `encrypted` stores it. */
async function sealedRecord(record: RunRecord) {
  const at = (field: string): Place => ({ kind: 'run', id: record.runId, field })
  const { end } = record
  return {
    ...record,
    state: await seal(record.state, at('state')),
    journal: await Promise.all(record.journal.map((entry) => sealedEntry(record.runId, entry))),
    ...(end && {
      end:
        'error' in end
          ? { error: { ...end.error, message: await sealText(end.error.message, at('end')) } }
          : end.output === undefined
            ? end
            : { ...end, output: await seal(end.output, at('end')) },
    }),
  }
}

/** An exchange as `encrypted` stores it. */
async function sealedExchange(
  conversationId: string,
  { runId, input, output }: ConversationExchange,
) {
  const at = (field: string): Place => ({ kind: 'conversation', id: conversationId, field })
  return {
    runId,
    input: await sealText(input, at(`input:${runId}`)),
    output: await seal(output, at(`output:${runId}`)),
  }
}

/** `value` with each envelope, or each JSON text of one, replaced by `<envelope>`. */
function shapeOf(value: unknown): unknown {
  if (typeof value === 'string' && value.startsWith('{"v":1')) return shapeOf(JSON.parse(value))
  if (Array.isArray(value)) return value.map(shapeOf)
  if (typeof value !== 'object' || value === null) return value
  if (['v', 'kid', 'iv', 'ct'].every((key) => key in value)) return '<envelope>'
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shapeOf(item)]))
}

/** The stores of `encrypted` under the fixed key, over fresh memory stores. */
async function stores() {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(KEY), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const keys: KeyRing = {
    current: () => ({ id: KID, key }),
    byId: (id) => (id === KID ? key : undefined),
  }
  const clock = fixedClock(0)
  const runs = memoryRunStore<JsonValue>({ clock })
  const conversations = memoryConversationStore({ clock })
  return {
    runs,
    conversations,
    sealedRuns: encrypted(runs, { keys }),
    sealedConversations: encrypted(conversations, { keys }),
  }
}

/** The fixture file. */
export async function sealedFile(pin: string) {
  const { record, exchanges } = await storedRun()
  const clear = { runs: [record], conversations: [{ conversationId: CONVERSATION, exchanges }] }
  const sealed = {
    runs: [await sealedRecord(record)],
    conversations: [
      {
        conversationId: CONVERSATION,
        exchanges: await Promise.all(
          exchanges.map((exchange) => sealedExchange(CONVERSATION, exchange)),
        ),
      },
    ],
  }

  // The reference opens what the generator sealed.
  const reading = await stores()
  for (const run of sealed.runs) await reading.runs.create(JSON.parse(JSON.stringify(run)))
  for (const exchange of sealed.conversations[0]?.exchanges ?? []) {
    await reading.conversations.append(CONVERSATION, exchange)
  }
  const opened = {
    runs: [await reading.sealedRuns.load(record.runId)],
    conversations: [
      {
        conversationId: CONVERSATION,
        exchanges: await reading.sealedConversations.load(CONVERSATION, { last: 10 }),
      },
    ],
  }
  if (canonicalize(opened) !== canonicalize(clear))
    throw new Error('sealed: the reference opens it to other records')

  // The reference seals the same records to the same shape.
  const writing = await stores()
  await writing.sealedRuns.create(record)
  for (const exchange of exchanges) await writing.sealedConversations.append(CONVERSATION, exchange)
  const own = {
    runs: [await writing.runs.load(record.runId)],
    conversations: [
      {
        conversationId: CONVERSATION,
        exchanges: await writing.conversations.load(CONVERSATION, { last: 10 }),
      },
    ],
  }
  if (canonicalize(shapeOf(own)) !== canonicalize(shapeOf(sealed))) {
    throw new Error('sealed: the reference seals the records to another shape')
  }
  const text = JSON.stringify(sealed)
  for (const forbidden of FORBIDDEN) {
    if (text.includes(forbidden)) throw new Error(`sealed: ${forbidden} is in clear`)
  }
  return {
    fixture: 'media-sealed',
    version: 1,
    pin,
    source: SOURCE,
    key: { kid: KID, key: Buffer.from(KEY).toString('hex') },
    forbidden: FORBIDDEN,
    clear,
    sealed,
  }
}
