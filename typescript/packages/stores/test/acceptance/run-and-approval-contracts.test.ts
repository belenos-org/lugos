// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-STO2 (plan.md, M24): the contracts of `RunStore` and `ApprovalStore` over each storage, and
// the fields of a record through every write.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { approvalStoreContract, runStoreContract } from '@lugos/testing/contracts'
import { afterAll, describe, expect, it } from 'vitest'
import { jsonStorage, openStores, type RecordStorage } from '../../src/index.ts'
import { memoryStorage } from '../support/memory-storage.ts'

const root = mkdtempSync(join(tmpdir(), 'lugos-contracts-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let made = 0
const STORAGES: readonly (readonly [string, () => RecordStorage])[] = [
  ['memory, in the tests only', memoryStorage],
  ['JSON files', () => jsonStorage(join(root, String(made++)))],
]

describe.each(STORAGES)('the stores over %s', (_, storage) => {
  const cases = [
    ...runStoreContract(() => openStores(storage()).runs),
    ...approvalStoreContract(() => openStores(storage()).approvals),
  ]
  for (const { name, run } of cases) it(name, run)

  it('FR-STO2: given a run and an approval with every field, one that no rule knows included, when each write of the two stores changes them, then each field not written is read back unchanged', async () => {
    const { runs, approvals } = openStores(storage())
    const state = {
      version: 1,
      runId: 'run-1',
      agent: 'desk',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Zoé \u0000' }] }],
      step: 1,
      usage: { inputTokens: 1, outputTokens: 2 },
      pendingToolCalls: [],
      toolResults: [],
      approvals: [],
    } as const
    const entry = { key: 'k1', attempt: 'a1' }
    const lease = { owner: 'p1', expiresAt: 10 }
    const run = {
      runId: 'run-1',
      state,
      status: 'running',
      version: 0,
      lease,
      journal: [entry],
      added: { later: [1.5, null] },
    } as const
    expect(await runs.create(run)).toEqual({ kind: 'ok' })
    expect(await runs.load('run-1')).toEqual(run)
    const taken = { ...run, version: 1, lease: { owner: 'p2', expiresAt: 30 } }
    expect(await runs.acquire('run-1', 0, taken.lease, 20)).toEqual({ kind: 'ok', record: taken })
    const held = { owner: 'p2', version: 1 }
    await runs.write('run-1', held, { entry: { key: 'k2' }, expiresAt: 40 })
    await runs.write('run-1', held, { status: 'interrupted', expiresAt: null })
    const { lease: _, ...released } = { ...run, version: 1, status: 'interrupted' }
    expect(await runs.load('run-1')).toEqual({ ...released, journal: [entry, { key: 'k2' }] })

    const request = {
      requestId: 'request-1',
      runId: 'run-1',
      callId: 'c1',
      toolName: 'send',
      input: { to: 'ana' },
      effect: 'external',
      assignees: ['ana'],
      createdAt: 1,
      expiresAt: 2,
      requestReason: 'needs a person',
      elicitation: { message: 'Who?', requestedSchema: { type: 'object', properties: {} } },
      outcomeUnknown: { key: 'k1' },
      status: 'pending',
      version: 0,
      added: { later: [1.5, null] },
    } as const
    await approvals.put(request)
    const update = {
      status: 'edited',
      answeredBy: 'ana',
      answeredAt: 3,
      reason: 'checked',
      editedInput: { to: 'bob' },
      content: { person: 'bob' },
      action: 'accept',
    } as const
    await approvals.answer('request-1', 0, update)
    const answered = { ...request, ...update, version: 1 }
    expect(await approvals.get('request-1')).toEqual(answered)
    expect(await approvals.forRun('run-1')).toEqual([answered])
    await approvals.saveRun('run-1', state)
    await approvals.claimRun('run-1', 1)
    expect(await approvals.loadRun('run-1')).toEqual({ state, version: 1, claimed: true })
  })
})
