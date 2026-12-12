// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Encrypting store wrappers (ADR 0017, section 7): content is sealed on the way in and opened on
// the way out; what a store compares, filters or orders on stays clear. A write re-seals only
// the fields it writes, with the ring's current key.
import type {
  ApprovalRecord,
  ApprovalUpdate,
  AuthorizationRef,
  ContentPart,
  Elicitation,
  JournalEntry,
  JsonValue,
  PartyRef,
  RunEnd,
  RunInput,
  RunParties,
  RunRecord,
  SerializedRunState,
} from '@lugos/core'
import { LugosError } from '@lugos/core'
import type { ApprovalRecordOf, RunRecordOf, Scope, StoredRunOf } from '../domain/stores.ts'
import { open, type Place, seal } from './cipher.ts'
import type { KeyRing } from './keys.ts'
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts'

/** The caller's key ring, read at every operation. */
export type EncryptOptions = { readonly keys: KeyRing }

/**
 * Seals and opens the values of one store kind under one scope. Opened values were sealed by this
 * wrapper for the same kind, record, field and tenant: the cipher authenticates that.
 */
function sealer(keys: KeyRing, kind: Place['kind'], scope: Scope | undefined) {
  // A plaintext that authenticates but is not JSON fails like any value that does not open: a
  // parser's own error would quote it.
  const opened = async (id: string, field: string, sealed: unknown) => {
    const text = await open(sealed, keys, scope, { kind, id, field })
    try {
      return JSON.parse(text)
    } catch {
      const where = `the sealed ${field} of ${kind} record ${id}`
      throw new LugosError('store_decrypt_failed', `${where} failed to open`)
    }
  }
  return {
    opened,
    seal: (id: string, field: string, value: unknown) =>
      seal(value, keys, scope, { kind, id, field }),
    /** A text, parts or references, sealed as the JSON text of its envelope. */
    text: async (id: string, field: string, value: unknown) =>
      JSON.stringify(await seal(value, keys, scope, { kind, id, field })),
    json: async (id: string, field: string, sealed: unknown) => {
      const value: JsonValue = await opened(id, field, sealed)
      return value
    },
    string: async (id: string, field: string, sealed: unknown) => {
      const value: string = await opened(id, field, sealed)
      return value
    },
    input: async (id: string, field: string, sealed: unknown) => {
      const value: RunInput = await opened(id, field, sealed)
      return value
    },
    parts: async (id: string, field: string, sealed: unknown) => {
      const value: readonly ContentPart[] = await opened(id, field, sealed)
      return value
    },
    state: async (id: string, sealed: unknown) => {
      const state: SerializedRunState = await opened(id, 'state', sealed)
      return state
    },
    ask: async (id: string, sealed: unknown) => {
      const ask: Elicitation = await opened(id, 'elicitation', sealed)
      return ask
    },
  }
}
type Sealer = ReturnType<typeof sealer>

/** A wrapper of `store` whose state and ask slots hold sealed values; see `EncryptOptions`. */
export function encrypted(
  store: ManagedRunStore<JsonValue>,
  options: EncryptOptions,
): ManagedRunStore
export function encrypted(
  store: ManagedApprovalStore<JsonValue, JsonValue>,
  options: EncryptOptions,
): ManagedApprovalStore
export function encrypted(
  store: ManagedConversationStore,
  options: EncryptOptions,
): ManagedConversationStore
export function encrypted(
  store:
    | ManagedRunStore<JsonValue>
    | ManagedApprovalStore<JsonValue, JsonValue>
    | ManagedConversationStore,
  { keys }: EncryptOptions,
): ManagedRunStore | ManagedApprovalStore | ManagedConversationStore {
  if (store.kind === 'run') return encryptedRuns(store, keys)
  if (store.kind === 'approval') return encryptedApprovals(store, keys)
  return {
    kind: store.kind,
    delete: (...args) => store.delete(...args),
    prune: (...args) => store.prune(...args),
    list: (...args) => store.list(...args),
    async load(conversationId, query, scope) {
      const box = sealer(keys, 'conversation', scope)
      const exchanges = await store.load(conversationId, query, scope)
      return Promise.all(
        exchanges.map(async ({ runId, input, output }) => ({
          runId,
          input: await box.input(conversationId, `input:${runId}`, input),
          output: await box.json(conversationId, `output:${runId}`, output),
        })),
      )
    },
    async append(conversationId, { runId, input, output }, scope) {
      const box = sealer(keys, 'conversation', scope)
      const sealed = {
        runId,
        input: await box.text(conversationId, `input:${runId}`, input),
        output: await box.seal(conversationId, `output:${runId}`, output),
      }
      return store.append(conversationId, sealed, scope)
    },
  }
}

/**
 * A journal entry's outcome, sealed or opened by `change` on its content slot; tool content's
 * parts by `parts`, sealed as one text part holding the JSON text of their envelope.
 */
async function journalEntry(
  entry: JournalEntry,
  change: (field: string, value: JsonValue) => Promise<JsonValue>,
  text: (field: string, value: string) => Promise<string>,
  parts: (field: string, value: readonly ContentPart[]) => Promise<readonly ContentPart[]>,
): Promise<JournalEntry> {
  const { outcome } = entry
  const field = `journal:${entry.key}`
  if (outcome === undefined) return entry
  if (outcome.type === 'returned') {
    return { ...entry, outcome: { ...outcome, value: await change(field, outcome.value) } }
  }
  if (outcome.type === 'coded') {
    return { ...entry, outcome: { ...outcome, message: await text(field, outcome.message) } }
  }
  if (outcome.type === 'attached') {
    const value = await change(field, outcome.value)
    const content = await parts(`content:${entry.key}`, outcome.content)
    return { ...entry, outcome: { ...outcome, value, content } }
  }
  const error = { ...outcome.error, message: await text(field, outcome.error.message) }
  return { ...entry, outcome: { ...outcome, error } }
}

/** A run's end, sealed or opened: its output or its error message. */
async function runEnd(
  end: RunEnd,
  change: (field: string, value: JsonValue) => Promise<JsonValue>,
  text: (field: string, value: string) => Promise<string>,
): Promise<RunEnd> {
  if ('error' in end)
    return { error: { ...end.error, message: await text('end', end.error.message) } }
  return end.output === undefined ? end : { ...end, output: await change('end', end.output) }
}

function encryptedRuns(store: ManagedRunStore<JsonValue>, keys: KeyRing): ManagedRunStore {
  const sealing = (box: Sealer, runId: string) =>
    [
      (field: string, value: JsonValue) => box.seal(runId, field, value),
      (field: string, value: string) => box.text(runId, field, value),
      async (field: string, value: readonly ContentPart[]): Promise<readonly ContentPart[]> => [
        { type: 'text', text: await box.text(runId, field, value) },
      ],
    ] as const
  const opening = (box: Sealer, runId: string) =>
    [
      (field: string, value: JsonValue) => box.json(runId, field, value),
      (field: string, value: string) => box.string(runId, field, value),
      (field: string, [sealed]: readonly ContentPart[]) => box.parts(runId, field, sealed?.text),
    ] as const
  const sealed = async (record: RunRecord, scope?: Scope): Promise<RunRecordOf<JsonValue>> => {
    const box = sealer(keys, 'run', scope)
    const [change, text, parts] = sealing(box, record.runId)
    // Sealed whole, the parties keep the shape of one, whose clear `kind` says nothing.
    const subject = record.parties && (await box.text(record.runId, 'parties', record.parties))
    return {
      ...record,
      ...(subject && { parties: { agent: { kind: 'service', subject } } }),
      state: await box.seal(record.runId, 'state', record.state),
      journal: await Promise.all(
        record.journal.map((entry) => journalEntry(entry, change, text, parts)),
      ),
      ...(record.end && { end: await runEnd(record.end, change, text) }),
    }
  }
  const opened = async (record: RunRecordOf<JsonValue>, scope?: Scope): Promise<RunRecord> => {
    const box = sealer(keys, 'run', scope)
    const [change, text, parts] = opening(box, record.runId)
    const { agent, user } = record.parties ?? {}
    const parties: RunParties | undefined =
      record.parties && (await box.opened(record.runId, 'parties', user ?? agent?.subject))
    return {
      ...record,
      ...(parties && { parties }),
      state: await box.state(record.runId, record.state),
      journal: await Promise.all(
        record.journal.map((entry) => journalEntry(entry, change, text, parts)),
      ),
      ...(record.end && { end: await runEnd(record.end, change, text) }),
    }
  }
  return {
    kind: store.kind,
    delete: (...args) => store.delete(...args),
    prune: (...args) => store.prune(...args),
    list: (...args) => store.list(...args),
    create: async (record, scope) => store.create(await sealed(record, scope), scope),
    async load(runId, scope) {
      const record = await store.load(runId, scope)
      return record && opened(record, scope)
    },
    async acquire(runId, version, lease, now, scope) {
      const acquired = await store.acquire(runId, version, lease, now, scope)
      if (acquired.kind === 'missing') return acquired
      return { kind: acquired.kind, record: await opened(acquired.record, scope) }
    },
    async write(runId, lease, update, scope) {
      const box = sealer(keys, 'run', scope)
      const [change, text, parts] = sealing(box, runId)
      const { state, entry, end } = update
      const write = {
        ...update,
        ...(state && { state: await box.seal(runId, 'state', state) }),
        ...(entry && { entry: await journalEntry(entry, change, text, parts) }),
        ...(end && { end: await runEnd(end, change, text) }),
      }
      return store.write(runId, lease, write, scope)
    },
  }
}

function encryptedApprovals(
  store: ManagedApprovalStore<JsonValue, JsonValue>,
  keys: KeyRing,
): ManagedApprovalStore {
  /** The answer fields of `update`, sealed. */
  const answer = async <Update extends ApprovalUpdate>(box: Sealer, id: string, update: Update) => {
    const { reason, editedInput, content, approver, authorization } = update
    const subject = approver && (await box.text(id, 'approver', approver))
    const reference = authorization && (await box.text(id, 'authorization', authorization))
    return {
      ...update,
      ...(subject && { approver: { kind: 'service' as const, subject } }),
      ...(reference && { authorization: { type: 'sealed', reference } }),
      ...(reason !== undefined && { reason: await box.text(id, 'reason', reason) }),
      ...(editedInput !== undefined && {
        editedInput: await box.seal(id, 'editedInput', editedInput),
      }),
      ...(content !== undefined && { content: await box.seal(id, 'content', content) }),
    }
  }
  const sealed = async (
    record: ApprovalRecord,
    scope?: Scope,
  ): Promise<ApprovalRecordOf<JsonValue>> => {
    const box = sealer(keys, 'approval', scope)
    const id = record.requestId
    const { input, requestReason, elicitation } = record
    return {
      ...(await answer(box, id, record)),
      ...(input !== undefined && { input: await box.seal(id, 'input', input) }),
      ...(requestReason !== undefined && {
        requestReason: await box.text(id, 'requestReason', requestReason),
      }),
      ...(elicitation !== undefined && {
        elicitation: await box.seal(id, 'elicitation', elicitation),
      }),
    }
  }
  const opened = async (
    record: ApprovalRecordOf<JsonValue>,
    scope?: Scope,
  ): Promise<ApprovalRecord> => {
    const box = sealer(keys, 'approval', scope)
    const id = record.requestId
    const { input, editedInput, content, reason, requestReason, elicitation, ...rest } = record
    const { approver: by, authorization: grant, ...clear } = rest
    const approver: PartyRef | undefined = by && (await box.opened(id, 'approver', by.subject))
    const authorization: AuthorizationRef | undefined =
      grant && (await box.opened(id, 'authorization', grant.reference))
    return {
      ...clear,
      ...(approver && { approver }),
      ...(authorization && { authorization }),
      ...(input !== undefined && { input: await box.json(id, 'input', input) }),
      ...(editedInput !== undefined && {
        editedInput: await box.json(id, 'editedInput', editedInput),
      }),
      ...(content !== undefined && { content: await box.json(id, 'content', content) }),
      ...(reason !== undefined && { reason: await box.string(id, 'reason', reason) }),
      ...(requestReason !== undefined && {
        requestReason: await box.string(id, 'requestReason', requestReason),
      }),
      ...(elicitation !== undefined && { elicitation: await box.ask(id, elicitation) }),
    }
  }
  const run = async (stored: StoredRunOf<JsonValue>, runId: string, scope?: Scope) => ({
    ...stored,
    state: await sealer(keys, 'approval', scope).state(runId, stored.state),
  })
  const records = (found: readonly ApprovalRecordOf<JsonValue>[], scope?: Scope) =>
    Promise.all(found.map((record) => opened(record, scope)))
  return {
    kind: store.kind,
    delete: (...args) => store.delete(...args),
    prune: (...args) => store.prune(...args),
    list: (...args) => store.list(...args),
    saveRun: async (runId, state, scope) =>
      store.saveRun(
        runId,
        await sealer(keys, 'approval', scope).seal(runId, 'state', state),
        scope,
      ),
    async loadRun(runId, scope) {
      const stored = await store.loadRun(runId, scope)
      return stored && run(stored, runId, scope)
    },
    async claimRun(runId, version, scope) {
      const claim = await store.claimRun(runId, version, scope)
      return claim.kind === 'missing'
        ? claim
        : { kind: claim.kind, run: await run(claim.run, runId, scope) }
    },
    async put(record, scope) {
      const written = await store.put(await sealed(record, scope), scope)
      return { kind: written.kind, record: await opened(written.record, scope) }
    },
    async get(requestId, scope) {
      const record = await store.get(requestId, scope)
      return record && opened(record, scope)
    },
    async answer(requestId, version, update, scope) {
      const box = sealer(keys, 'approval', scope)
      const written = await store.answer(
        requestId,
        version,
        await answer(box, requestId, update),
        scope,
      )
      if (written.kind === 'missing') return written
      return { kind: written.kind, record: await opened(written.record, scope) }
    },
    pendingFor: async (query, scope) => records(await store.pendingFor(query, scope), scope),
    forRun: async (runId, scope) => records(await store.forRun(runId, scope), scope),
  }
}
