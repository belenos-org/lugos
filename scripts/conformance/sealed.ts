// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reference's half of the sealed-store interop (ADR 0021, section 3; FR-PRT15), through its
// own `encrypted` over a memory approval store with JSON slots and a WebCrypto key ring. A store
// file holds what the inner store holds once `encrypted` has written the input: each run's sealed
// state and each record with its sealed slots, under its tenant. An opened file holds what
// `encrypted` reads back from such a store, in the input's own shape. Records are compared as
// canonical JSON, never as sealed bytes, which differ by their random IVs.
import type { ApprovalRecord, JsonValue, SerializedRunState } from '@lugos/core'
import { encrypted, type KeyRing, type Scope } from '@lugos/governance'
import { memoryApprovalStore } from '@lugos/hitl'
import { fixedClock } from '@lugos/testing'
import { canonicalize } from './canonical.ts'

/** A stored run under its tenant; `state` is clear in the input, sealed in a store file. */
export type RunEntry<State> = { readonly runId: string; readonly tenant?: string; state: State }
/** An approval record under its tenant. */
export type ApprovalEntry<Record> = { readonly tenant?: string; readonly record: Record }
/** The records of an approval store: the input, a store file, or an opened file. */
export type Contents<State, Record> = {
  readonly runs: readonly RunEntry<State>[]
  readonly approvals: readonly ApprovalEntry<Record>[]
}
/** The input: the test key and the clear records. */
export type SealedInput = Contents<SerializedRunState, ApprovalRecord> & {
  readonly key: { readonly kid: string; readonly key: string }
}
/** What a party seals: the inner store's runs and records. */
export type StoreFile = Contents<
  JsonValue,
  { readonly requestId: string } & Record<string, unknown>
>

const scopeOf = (tenant: string | undefined): Scope | undefined =>
  tenant === undefined ? undefined : { tenant }

/** How a run or a record is named in a problem. */
export const labelOf = (kind: 'run' | 'approval', id: string, tenant: string | undefined) =>
  `${kind} ${id}${tenant === undefined ? '' : ` (tenant ${tenant})`}`

/** The key ring of the input's one key, which both seals and opens. */
async function ringOf({ kid, key }: SealedInput['key']): Promise<KeyRing> {
  const bytes = Uint8Array.from(key.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
  const cryptoKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  return {
    current: () => ({ id: kid, key: cryptoKey }),
    byId: (id) => (id === kid ? cryptoKey : undefined),
  }
}

/** The input's records sealed by the reference: what its inner store then holds. */
export async function sealStore(input: SealedInput): Promise<StoreFile> {
  const inner = memoryApprovalStore<JsonValue, JsonValue>({ clock: fixedClock(0) })
  const store = encrypted(inner, { keys: await ringOf(input.key) })
  const runs: RunEntry<JsonValue>[] = []
  for (const { runId, tenant, state } of input.runs) {
    await store.saveRun(runId, state, scopeOf(tenant))
    const stored = await inner.loadRun(runId, scopeOf(tenant))
    if (stored === undefined) throw new Error(`${labelOf('run', runId, tenant)}: not stored`)
    runs.push({ runId, ...(tenant !== undefined && { tenant }), state: stored.state })
  }
  const approvals: StoreFile['approvals'][number][] = []
  for (const { tenant, record } of input.approvals) {
    await store.put(record, scopeOf(tenant))
    const stored = await inner.get(record.requestId, scopeOf(tenant))
    if (stored === undefined) {
      throw new Error(`${labelOf('approval', record.requestId, tenant)}: not stored`)
    }
    approvals.push({ ...(tenant !== undefined && { tenant }), record: stored })
  }
  return { runs, approvals }
}

/** The problem of `error`: its code when it has one. */
const reasonOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : String(error)

/**
 * `store`, opened by the reference: the records it opens, in the input's shape, and the problems
 * of the input's runs and records it cannot find or open or that open to another value than the
 * input's (named `inputName`), each named.
 */
export async function openStore(
  input: SealedInput,
  store: StoreFile,
  inputName: string,
): Promise<{ opened: Contents<SerializedRunState, ApprovalRecord>; problems: string[] }> {
  const inner = memoryApprovalStore<JsonValue, JsonValue>({ clock: fixedClock(0) })
  const reading = encrypted(inner, { keys: await ringOf(input.key) })
  const problems: string[] = []
  const runs: RunEntry<SerializedRunState>[] = []
  for (const { runId, tenant, state } of input.runs) {
    const label = labelOf('run', runId, tenant)
    const sealed = store.runs.find((run) => run.runId === runId && run.tenant === tenant)
    if (sealed === undefined) {
      problems.push(`${label}: missing`)
      continue
    }
    await inner.saveRun(runId, sealed.state, scopeOf(tenant))
    try {
      const opened = await reading.loadRun(runId, scopeOf(tenant))
      if (opened === undefined || canonicalize(opened.state) !== canonicalize(state)) {
        problems.push(`${label}: differs from ${inputName}`)
      } else runs.push({ runId, ...(tenant !== undefined && { tenant }), state: opened.state })
    } catch (error) {
      problems.push(`${label}: the reference cannot open it (${reasonOf(error)})`)
    }
  }
  const approvals: ApprovalEntry<ApprovalRecord>[] = []
  for (const { tenant, record } of input.approvals) {
    const { requestId } = record
    const label = labelOf('approval', requestId, tenant)
    const sealed = store.approvals.find(
      (entry) => entry.record.requestId === requestId && entry.tenant === tenant,
    )
    if (sealed === undefined) {
      problems.push(`${label}: missing`)
      continue
    }
    // A store file is untrusted text: the inner store takes its record as its slots hold it.
    await inner.put(sealed.record as Parameters<typeof inner.put>[0], scopeOf(tenant))
    try {
      const opened = await reading.get(requestId, scopeOf(tenant))
      if (opened === undefined || canonicalize(opened) !== canonicalize(record)) {
        problems.push(`${label}: differs from ${inputName}`)
      } else approvals.push({ ...(tenant !== undefined && { tenant }), record: opened })
    } catch (error) {
      problems.push(`${label}: the reference cannot open it (${reasonOf(error)})`)
    }
  }
  return { opened: { runs, approvals }, problems }
}

/**
 * The problems of `opened` against the input: each run and record of the input missing from it
 * or whose canonical JSON differs, and each run or record it holds that the input does not.
 */
export function compareOpened(
  input: SealedInput,
  opened: Contents<unknown, { readonly requestId?: unknown }>,
  inputName: string,
): string[] {
  const problems: string[] = []
  for (const { runId, tenant, state } of input.runs) {
    const label = labelOf('run', runId, tenant)
    const found = opened.runs.find((run) => run.runId === runId && run.tenant === tenant)
    if (found === undefined) problems.push(`${label}: missing`)
    else if (canonicalize(found.state) !== canonicalize(state)) {
      problems.push(`${label}: differs from ${inputName}`)
    }
  }
  for (const { tenant, record } of input.approvals) {
    const label = labelOf('approval', record.requestId, tenant)
    const found = opened.approvals.find(
      (entry) => entry.record.requestId === record.requestId && entry.tenant === tenant,
    )
    if (found === undefined) problems.push(`${label}: missing`)
    else if (canonicalize(found.record) !== canonicalize(record)) {
      problems.push(`${label}: differs from ${inputName}`)
    }
  }
  for (const { runId, tenant } of opened.runs) {
    if (!input.runs.some((run) => run.runId === runId && run.tenant === tenant)) {
      problems.push(`${labelOf('run', runId, tenant)}: not in ${inputName}`)
    }
  }
  for (const { tenant, record } of opened.approvals) {
    const id = String(record.requestId)
    if (
      !input.approvals.some((entry) => entry.record.requestId === id && entry.tenant === tenant)
    ) {
      problems.push(`${labelOf('approval', id, tenant)}: not in ${inputName}`)
    }
  }
  return problems
}
