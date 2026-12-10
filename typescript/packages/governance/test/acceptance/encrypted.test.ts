// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV17 to FR-GOV20 (ADR 0017, section 7): encrypting store wrappers pass the plain stores'
// contracts, keep content sealed and clear fields clear, refuse every tampered or misplaced
// ciphertext, and read the caller's keys at every operation. Test keys are generated at run time.
import {
  type ApprovalRecord,
  type JournalEntry,
  type JsonValue,
  LugosConfigError,
  type RunRecord,
  type SerializedRunState,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import {
  approvalStoreContract,
  approvalStoreLifecycleContract,
  conversationStoreContract,
  conversationStoreLifecycleContract,
  runStoreContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { encrypted, type KeyRing, type Scope } from '../../src/index.ts'
import {
  callTurn,
  collect,
  LEASE_MS,
  movableClock,
  recoveredRun,
  scripted,
  writeTool,
} from '../support/runs.ts'

const FAR = 10 ** 12
const aes = (length = 256, usages: KeyUsage[] = ['encrypt', 'decrypt'], extractable = false) =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length }, extractable, usages)

/** A ring over `keys` whose current key the test moves; it records every call and its scope. */
function ring(keys: Map<string, CryptoKey>, first: string) {
  let current = first
  const calls = { current: [] as (Scope | undefined)[], byId: [] as (Scope | undefined)[] }
  const keyRing: KeyRing = {
    current(scope) {
      calls.current.push(scope)
      const key = keys.get(current)
      if (key === undefined) throw new Error(`no key ${current}`)
      return { id: current, key }
    },
    async byId(id, scope) {
      calls.byId.push(scope)
      return keys.get(id)
    },
  }
  return {
    keys: keyRing,
    calls,
    use(id: string) {
      current = id
    },
  }
}

const oneKey = async () => ring(new Map([['k1', await aes()]]), 'k1')

const state = (runId: string, text: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'assistant',
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

/** Whether `value` is an envelope, or its JSON text, whose IV is 12 bytes. */
function isEnvelope(value: unknown): boolean {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  if (typeof parsed !== 'object' || parsed === null || !('iv' in parsed) || !('kid' in parsed)) {
    return false
  }
  const { iv, kid } = parsed
  const bytes = typeof iv === 'string' ? atob(iv.replaceAll('-', '+').replaceAll('_', '/')) : ''
  return 'v' in parsed && parsed.v === 1 && typeof kid === 'string' && bytes.length === 12
}

const kidOf = (value: unknown): unknown => {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  return typeof parsed === 'object' && parsed !== null && 'kid' in parsed ? parsed.kid : undefined
}

describe('encrypted stores', () => {
  it('FR-GOV17: given encrypted wrappers over the memory stores with JsonValue slots and an AES-256-GCM key ring, when the store and lifecycle contracts run and a durable agent with an approval and a conversation is killed after its reply save point, recovered, interrupted and resumed through a desk on them, then every case passes and the run ends end with the output it has over plain stores', async () => {
    const { keys } = await oneKey()
    const clock = fixedClock(0)
    const cases = [
      ...runStoreContract(() => encrypted(memoryRunStore<JsonValue>({ clock }), { keys })),
      ...approvalStoreContract(() =>
        encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock }), { keys }),
      ),
      ...conversationStoreContract(() => encrypted(memoryConversationStore({ clock }), { keys })),
      ...runStoreLifecycleContract((at) =>
        encrypted(memoryRunStore<JsonValue>({ clock: at }), { keys }),
      ),
      ...approvalStoreLifecycleContract((at) =>
        encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock: at }), { keys }),
      ),
      ...conversationStoreLifecycleContract((at) =>
        encrypted(memoryConversationStore({ clock: at }), { keys }),
      ),
    ]
    const failed: string[] = []
    for (const { name, run } of cases)
      await run().catch((error) => failed.push(`${name}: ${error}`))
    expect(failed).toEqual([])

    const sealedClock = movableClock(1_000)
    const sealed = await recoveredRun({
      runs: encrypted(memoryRunStore<JsonValue>({ clock: sealedClock }), { keys }),
      approvals: encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock: sealedClock }), {
        keys,
      }),
      conversations: encrypted(memoryConversationStore({ clock: sealedClock }), { keys }),
      clock: sealedClock,
      input: 'Send hello.',
    })
    const plainClock = movableClock(1_000)
    const plain = await recoveredRun({
      runs: memoryRunStore({ clock: plainClock }),
      approvals: memoryApprovalStore({ clock: plainClock }),
      conversations: memoryConversationStore({ clock: plainClock }),
      clock: plainClock,
      input: 'Send hello.',
    })
    expect(sealed.stopReason).toBe('end')
    expect(sealed.output).toEqual(plain.output)
  })

  it('FR-GOV18: given canaries in every content field of runs, journals, ends, approvals and conversations written through the encrypted stores, when the inner stores are serialized, then no canary appears, every clear field equals its value in plain stores holding the same data, and each sealed slot holds an envelope with a 12-byte IV', async () => {
    const { keys } = await oneKey()
    const clock = fixedClock(500)
    const inner = {
      runs: memoryRunStore<JsonValue>({ clock }),
      approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
      conversations: memoryConversationStore({ clock }),
    }
    const plain = {
      runs: memoryRunStore({ clock }),
      approvals: memoryApprovalStore({ clock }),
      conversations: memoryConversationStore({ clock }),
    }
    const sealed = {
      runs: encrypted(inner.runs, { keys }),
      approvals: encrypted(inner.approvals, { keys }),
      conversations: encrypted(inner.conversations, { keys }),
    }
    const journal: JournalEntry[] = [
      {
        key: 'r1:1:0',
        outcome: { type: 'returned', value: { said: 'CANARY-VALUE' }, usage: { inputTokens: 3 } },
      },
      { key: 'r1:1:1', outcome: { type: 'coded', code: 'tool_failed', message: 'CANARY-CODED' } },
      {
        key: 'r1:1:2',
        attempt: 'q0',
        outcome: {
          type: 'threw',
          error: { name: 'TypeError', message: 'CANARY-THREW', code: 'x' },
        },
      },
      { key: 'r1:1:3' },
    ]
    const runs: RunRecord[] = [
      {
        runId: 'r1',
        state: state('r1', 'CANARY-STATE'),
        status: 'ended',
        end: { stopReason: 'end', output: 'CANARY-OUTPUT' },
        version: 2,
        journal,
      },
      {
        runId: 'r2',
        state: state('r2', 'CANARY-STATE'),
        status: 'ended',
        end: { error: { name: 'LugosError', message: 'CANARY-ERROR', code: 'model_failed' } },
        version: 0,
        journal: [],
      },
    ]
    const elicitation = { message: 'CANARY-ASK', requestedSchema: { type: 'object' } }
    const records: ApprovalRecord[] = [
      {
        requestId: 'q1',
        runId: 'r1',
        callId: 'c1',
        toolName: 'send',
        input: { to: 'CANARY-INPUT' },
        effect: 'write',
        assignees: ['ana'],
        createdAt: 100,
        expiresAt: FAR,
        status: 'pending',
        requestReason: 'CANARY-REQUEST',
        version: 0,
      },
      {
        requestId: 'q2',
        runId: 'r1',
        assignees: ['ana'],
        createdAt: 100,
        expiresAt: FAR,
        status: 'pending',
        elicitation,
        outcomeUnknown: { key: 'r1:1:0' },
        version: 0,
      },
    ]
    for (const store of [sealed, plain]) {
      for (const record of runs) await store.runs.create(record)
      await store.approvals.saveRun('r1', state('r1', 'CANARY-STORED'))
      for (const record of records) await store.approvals.put(record)
      await store.approvals.answer('q1', 0, {
        status: 'edited',
        answeredBy: 'ana',
        answeredAt: 200,
        editedInput: { to: 'CANARY-EDITED' },
        reason: 'CANARY-REASON',
      })
      await store.approvals.answer('q2', 0, {
        status: 'approved',
        answeredBy: 'ana',
        answeredAt: 200,
        content: { pick: 'CANARY-CONTENT' },
        action: 'accept',
      })
      await store.conversations.append('c1', {
        runId: 'r1',
        input: 'CANARY-IN',
        output: { text: 'CANARY-OUT' },
      })
    }

    const stored = {
      runs: await Promise.all(['r1', 'r2'].map((id) => inner.runs.load(id))),
      run: await inner.approvals.loadRun('r1'),
      records: await inner.approvals.forRun('r1'),
      exchanges: await inner.conversations.load('c1', { last: 5 }),
    }
    expect(JSON.stringify(stored)).not.toContain('CANARY')
    expect(JSON.stringify(inner.approvals.toJSON())).not.toContain('CANARY')
    expect(await sealed.runs.load('r1')).toEqual(await plain.runs.load('r1'))

    const slots: unknown[] = []
    const mask = (value: unknown) => {
      slots.push(value)
      return 'SEALED'
    }
    const maskEntry = (entry: JournalEntry) => {
      const { outcome } = entry
      if (outcome === undefined) return entry
      if (outcome.type === 'returned')
        return { ...entry, outcome: { ...outcome, value: mask(outcome.value) } }
      if (outcome.type === 'coded')
        return { ...entry, outcome: { ...outcome, message: mask(outcome.message) } }
      if (outcome.type === 'attached') {
        const content = mask(outcome.content)
        return { ...entry, outcome: { ...outcome, value: mask(outcome.value), content } }
      }
      return {
        ...entry,
        outcome: { ...outcome, error: { ...outcome.error, message: mask(outcome.error.message) } },
      }
    }
    const maskRun = (
      record:
        | {
            readonly state: unknown
            readonly journal: readonly JournalEntry[]
            readonly end?: RunRecord['end']
          }
        | undefined,
    ) =>
      record && {
        ...record,
        state: mask(record.state),
        journal: record.journal.map(maskEntry),
        ...(record.end &&
          ('error' in record.end
            ? { end: { error: { ...record.end.error, message: mask(record.end.error.message) } } }
            : { end: { ...record.end, output: mask(record.end.output) } })),
      }
    const sealedFields = [
      'input',
      'editedInput',
      'content',
      'reason',
      'requestReason',
      'elicitation',
    ] as const
    const maskRecord = (record: object) =>
      Object.fromEntries(
        Object.entries(record).map(([key, value]) => [
          key,
          sealedFields.some((field) => field === key) ? mask(value) : value,
        ]),
      )
    const plainRuns = await Promise.all(['r1', 'r2'].map((id) => plain.runs.load(id)))
    const plainRun = await plain.approvals.loadRun('r1')
    const plainRecords = await plain.approvals.forRun('r1')
    const plainExchanges = await plain.conversations.load('c1', { last: 5 })
    const exchange = (value: {
      readonly runId: string
      readonly input: unknown
      readonly output: unknown
    }) => ({
      ...value,
      input: mask(value.input),
      output: mask(value.output),
    })
    // Each view of the inner stores, masked, equals the plain one masked; its masked slots are
    // all envelopes: 7 in the runs, 1 stored run, 6 in the requests, 2 in the exchange.
    const views = [
      [() => stored.runs.map(maskRun), () => plainRuns.map(maskRun), 7],
      [
        () => ({ ...stored.run, state: mask(stored.run?.state) }),
        () => ({ ...plainRun, state: mask(plainRun?.state) }),
        1,
      ],
      [() => stored.records.map(maskRecord), () => plainRecords.map(maskRecord), 6],
      [() => stored.exchanges.map(exchange), () => plainExchanges.map(exchange), 2],
    ] as const
    for (const [sealedView, plainView, count] of views) {
      const view = sealedView()
      const sealedSlots = slots.splice(0)
      expect(view).toEqual(plainView())
      slots.length = 0
      expect(sealedSlots).toHaveLength(count)
      expect(sealedSlots.every(isEnvelope)).toBe(true)
    }
  })

  it('FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a sealed value moves to another record, tenant, field or store kind, a key id names no key, a clear value stands where a sealed one is expected, and a durable run’s key ring rejects at a save point, then each read rejects store_decrypt_failed, or store_key_unavailable for the unknown key, and the run ends run_store_failed', async () => {
    // k1b names the same key as k1: only the associated data tells a relabelled value apart.
    const key = await aes()
    const { keys } = ring(
      new Map([
        ['k1', key],
        ['k1b', key],
      ]),
      'k1',
    )
    const clock = fixedClock(0)
    const A: Scope = { tenant: 'A' }
    const B: Scope = { tenant: 'B' }
    const inner = {
      runs: memoryRunStore<JsonValue>({ clock }),
      approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
      conversations: memoryConversationStore({ clock }),
    }
    const runs = encrypted(inner.runs, { keys })
    const approvals = encrypted(inner.approvals, { keys })
    const conversations = encrypted(inner.conversations, { keys })
    const lease = { owner: 'o', expiresAt: FAR }
    for (const scope of [A, B]) {
      for (const id of ['x', 'y']) {
        await runs.create(
          {
            runId: id,
            state: state(id, 'secret'),
            status: 'running',
            version: 0,
            lease,
            journal: [],
          },
          scope,
        )
        await approvals.saveRun(id, state(id, 'secret'), scope)
        await conversations.append(
          id,
          { runId: `${id}-1`, input: 'secret', output: 'secret' },
          scope,
        )
      }
    }
    // One accessor per kind: the sealed value of a record, how to put another there, how to read.
    const kinds = {
      run: {
        sealed: async (id: string, scope: Scope) =>
          (await inner.runs.load(id, scope))?.state ?? null,
        put: (id: string, value: JsonValue, scope: Scope) =>
          inner.runs.write(id, { owner: 'o', version: 0 }, { state: value, expiresAt: FAR }, scope),
        read: (id: string, scope: Scope) => runs.load(id, scope),
      },
      approval: {
        sealed: async (id: string, scope: Scope) =>
          (await inner.approvals.loadRun(id, scope))?.state ?? null,
        put: (id: string, value: JsonValue, scope: Scope) =>
          inner.approvals.saveRun(id, value, scope),
        read: (id: string, scope: Scope) => approvals.loadRun(id, scope),
      },
      conversation: {
        sealed: async (id: string, scope: Scope) =>
          (await inner.conversations.load(id, { last: 1 }, scope))[0]?.output ?? null,
        put: async (id: string, value: JsonValue, scope: Scope) => {
          const [held] = await inner.conversations.load(id, { last: 1 }, scope)
          if (held === undefined) throw new Error(`no exchange in ${id}`)
          await inner.conversations.delete(id, scope)
          await inner.conversations.append(id, { ...held, output: value }, scope)
        },
        read: (id: string, scope: Scope) => conversations.load(id, { last: 1 }, scope),
      },
    }
    const refusal = (read: Promise<unknown>) =>
      read.then(
        () => 'read',
        (error: { code?: string }) => error.code,
      )
    const flip = (
      envelope: JsonValue,
      change: (fields: Record<string, string>) => Record<string, string>,
    ) => {
      if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope))
        return envelope
      const fields: Record<string, string> = {}
      for (const [key, value] of Object.entries(envelope))
        if (typeof value === 'string') fields[key] = value
      return { ...envelope, ...change(fields) }
    }
    for (const [name, kind] of Object.entries(kinds)) {
      const original = await kind.sealed('x', A)
      const outcomes: Record<string, unknown> = {}
      // (a) One byte of the ciphertext changes.
      await kind.put(
        'x',
        flip(original, ({ ct = '' }) => ({ ct: `${ct[0] === 'A' ? 'B' : 'A'}${ct.slice(1)}` })),
        A,
      )
      outcomes.a = await refusal(kind.read('x', A))
      // (b) The sealed value of x moves to y; (c) to the same id in tenant B.
      await kind.put('y', original, A)
      outcomes.b = await refusal(kind.read('y', A))
      await kind.put('x', original, B)
      outcomes.c = await refusal(kind.read('x', B))
      // (e) The key id names no key; (f) a clear value stands where a sealed one is expected.
      await kind.put(
        'x',
        flip(original, () => ({ kid: 'retired' })),
        A,
      )
      outcomes.e = await refusal(kind.read('x', A))
      // A sealed value relabelled with another key id fails to open, even under the same key.
      await kind.put(
        'x',
        flip(original, () => ({ kid: 'k1b' })),
        A,
      )
      outcomes.kid = await refusal(kind.read('x', A))
      await kind.put('x', { v: 1, text: 'clear' }, A)
      outcomes.f = await refusal(kind.read('x', A))
      expect({ name, ...outcomes }).toEqual({
        name,
        a: 'store_decrypt_failed',
        b: 'store_decrypt_failed',
        c: 'store_decrypt_failed',
        e: 'store_key_unavailable',
        kid: 'store_decrypt_failed',
        f: 'store_decrypt_failed',
      })
    }
    // (d) A run's sealed state moved to the same run's stored run in the approval store (another
    // store kind), and a request's sealed input moved to its content (another field).
    await kinds.approval.put('y', await kinds.run.sealed('y', B), B)
    expect(await refusal(kinds.approval.read('y', B))).toBe('store_decrypt_failed')
    await approvals.put({
      requestId: 'q',
      runId: 'y',
      input: { to: 'secret' },
      assignees: [],
      createdAt: 0,
      expiresAt: FAR,
      status: 'pending',
      version: 0,
    })
    const input = (await inner.approvals.get('q'))?.input ?? null
    await inner.approvals.answer('q', 0, { status: 'approved', content: input })
    expect(await refusal(approvals.get('q'))).toBe('store_decrypt_failed')

    // (g) A key ring that rejects in `current` at a durable run's save point.
    const broken: KeyRing = {
      current: () => Promise.reject(new Error('vault down')),
      byId: () => undefined,
    }
    const at = movableClock(1_000)
    const desk = createApprovals({
      store: encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock: at }), { keys: broken }),
      clock: at,
      runs: {
        store: encrypted(memoryRunStore<JsonValue>({ clock: at }), { keys: broken }),
        ids: sequentialIds('l-'),
        leaseMs: LEASE_MS,
      },
    })
    const events = await collect(
      scripted([writeTool('send')], [callTurn(['send'])], at, 'g-').run('Send.', {
        durable: desk.durableRun(),
      }),
    )
    expect(events.at(-1)).toMatchObject({ type: 'run.error', error: { code: 'run_store_failed' } })
  })

  it('FR-GOV20: given a key ring moving from k1 to k2 that records its calls and scopes, AES-GCM 128-bit and HMAC current keys, and a decrypt-only key, when records are written under k1, read and rewritten under k2, a value is sealed twice and each wrong key is used, then old records open by id, rewritten fields carry k2, the ring is read at every operation with the call’s scope, two seals differ, each wrong key rejects LugosConfigError and the decrypt-only key opens', async () => {
    const k1 = await aes(256, ['encrypt', 'decrypt'], true)
    const keyRing = ring(
      new Map([
        ['k1', k1],
        ['k2', await aes()],
      ]),
      'k1',
    )
    const { keys, calls } = keyRing
    const clock = fixedClock(0)
    const A: Scope = { tenant: 'A' }
    const inner = {
      runs: memoryRunStore<JsonValue>({ clock }),
      approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
    }
    const runs = encrypted(inner.runs, { keys })
    const approvals = encrypted(inner.approvals, { keys })
    const lease = { owner: 'o', expiresAt: FAR }
    await runs.create(
      {
        runId: 'r1',
        state: state('r1', 'same'),
        status: 'running',
        version: 0,
        lease,
        journal: [],
      },
      A,
    )
    await runs.create(
      {
        runId: 'r2',
        state: state('r1', 'same'),
        status: 'running',
        version: 0,
        lease,
        journal: [],
      },
      A,
    )
    const request: ApprovalRecord = {
      requestId: 'q1',
      runId: 'r1',
      input: { to: 'x' },
      assignees: [],
      createdAt: 0,
      expiresAt: FAR,
      status: 'pending',
      version: 0,
    }
    await approvals.put(request, A)
    expect(calls.current.length).toBe(3)
    expect(calls.current.every((scope) => scope === A)).toBe(true)
    const r1 = await inner.runs.load('r1', A)
    const r2 = await inner.runs.load('r2', A)
    expect(JSON.stringify(r1?.state)).not.toBe(JSON.stringify(r2?.state))

    keyRing.use('k2')
    const before = calls.byId.length
    expect(await runs.load('r1', A)).toMatchObject({ state: state('r1', 'same') })
    expect(await approvals.get('q1', A)).toMatchObject({ input: { to: 'x' } })
    expect(calls.byId.length).toBe(before + 2)
    expect(calls.byId.slice(before)).toEqual([A, A])
    expect(await runs.load('r1', A)).toBeDefined()
    expect(calls.byId.length).toBe(before + 3)

    await runs.write(
      'r1',
      { owner: 'o', version: 0 },
      { state: state('r1', 'next'), expiresAt: FAR },
      A,
    )
    await approvals.answer(
      'q1',
      0,
      { status: 'edited', editedInput: { to: 'y' }, reason: 'why', answeredBy: 'ana' },
      A,
    )
    expect(kidOf((await inner.runs.load('r1', A))?.state)).toBe('k2')
    const answered = await inner.approvals.get('q1', A)
    expect([kidOf(answered?.editedInput), kidOf(answered?.reason), kidOf(answered?.input)]).toEqual(
      ['k2', 'k2', 'k1'],
    )

    const wrong = [
      await aes(128),
      await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    ]
    for (const key of wrong) {
      const bad: KeyRing = { current: () => ({ id: 'bad', key }), byId: () => key }
      const store = encrypted(memoryRunStore<JsonValue>({ clock }), { keys: bad })
      await expect(
        store.create({
          runId: 'b',
          state: state('b', 'x'),
          status: 'running',
          version: 0,
          journal: [],
        }),
      ).rejects.toThrow(LugosConfigError)
      expect(await store.load('b')).toBeUndefined()
    }

    const raw = await crypto.subtle.exportKey('raw', k1)
    const decryptOnly = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
    const retired: KeyRing = {
      current: () => Promise.reject(new Error('sealing closed')),
      byId: () => decryptOnly,
    }
    expect(await encrypted(inner.runs, { keys: retired }).load('r2', A)).toMatchObject({
      state: state('r1', 'same'),
    })
  })
})
