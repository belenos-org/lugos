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

/** The clear records of the fixture, or a store's records as the inner stores hold them. */
export type MediaRecords = {
  readonly runs: readonly unknown[]
  readonly conversations: readonly {
    readonly conversationId: string
    readonly exchanges: readonly unknown[]
  }[]
}

/**
 * `clear` sealed by the reference's own `encrypted` under the fixture's key, as its inner stores
 * then hold it: the form a language's writer of the sealed-store interop writes to
 * `conformance/out/<language>/sealed/media.json` (FR-PMD12), with random IVs.
 */
export async function sealMediaStore(clear: MediaRecords): Promise<MediaRecords> {
  const writing = await stores()
  const runs: unknown[] = []
  for (const run of clear.runs as RunRecord[]) {
    await writing.sealedRuns.create(run)
    runs.push(await writing.runs.load(run.runId))
  }
  const conversations: MediaRecords['conversations'][number][] = []
  for (const { conversationId, exchanges } of clear.conversations) {
    for (const exchange of exchanges as ConversationExchange[]) {
      await writing.sealedConversations.append(conversationId, exchange)
    }
    const held = await writing.conversations.load(conversationId, { last: exchanges.length })
    conversations.push({ conversationId, exchanges: held })
  }
  return { runs, conversations }
}

const reasonOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : String(error)

/**
 * The problems of `store`, a sealed media store as the inner stores hold it, against the clear
 * records of `fixture`: each forbidden text it holds in clear (counted from 1); then each run and
 * conversation of the clear records that it lacks, that the reference's `encrypted` cannot open
 * under the fixture's key, or that it opens to other records than the clear ones, compared as
 * canonical JSON. `name` names the clear records in the problems.
 */
export async function openMediaStore(
  fixture: { readonly clear: MediaRecords; readonly forbidden: readonly string[] },
  store: MediaRecords,
  name: string,
): Promise<{ problems: string[] }> {
  const problems: string[] = []
  const text = JSON.stringify(store)
  fixture.forbidden.forEach((forbidden, at) => {
    if (text.includes(forbidden))
      problems.push(`holds forbidden text ${at + 1} of ${name} in clear`)
  })
  const reading = await stores()
  for (const clear of fixture.clear.runs as RunRecord[]) {
    const label = `run ${clear.runId}`
    const sealed = (store.runs as RunRecord[]).find((run) => run.runId === clear.runId)
    if (sealed === undefined) {
      problems.push(`${label}: missing`)
      continue
    }
    try {
      // A store file is untrusted text: the inner store takes the record as its slots hold it.
      await reading.runs.create(JSON.parse(JSON.stringify(sealed)))
      const opened = await reading.sealedRuns.load(clear.runId)
      if (canonicalize(opened) !== canonicalize(clear))
        problems.push(`${label}: differs from ${name}`)
    } catch (error) {
      problems.push(`${label}: the reference cannot open it (${reasonOf(error)})`)
    }
  }
  for (const clear of fixture.clear.conversations) {
    const label = `conversation ${clear.conversationId}`
    const sealed = store.conversations.find((talk) => talk.conversationId === clear.conversationId)
    if (sealed === undefined) {
      problems.push(`${label}: missing`)
      continue
    }
    try {
      for (const exchange of sealed.exchanges as ConversationExchange[]) {
        await reading.conversations.append(clear.conversationId, exchange)
      }
      const opened = await reading.sealedConversations.load(clear.conversationId, {
        last: Math.max(1, sealed.exchanges.length, clear.exchanges.length),
      })
      if (canonicalize(opened) !== canonicalize(clear.exchanges)) {
        problems.push(`${label}: differs from ${name}`)
      }
    } catch (error) {
      problems.push(`${label}: the reference cannot open it (${reasonOf(error)})`)
    }
  }
  return { problems }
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
  const { problems } = await openMediaStore({ clear, forbidden: FORBIDDEN }, sealed, 'sealed')
  if (problems.length > 0) {
    throw new Error(`sealed: the reference opens it to other records (${problems.join('; ')})`)
  }

  // The reference seals the same records to the same shape.
  const own = await sealMediaStore(clear)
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
