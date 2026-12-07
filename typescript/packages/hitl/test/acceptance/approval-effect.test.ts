// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Approval requests carry the tool's effect, and records keep the request's own reason (ADR 0006,
// section 9): FR-H8, through real agent runs, the reference memory store and the shared contract.
import type { ApprovalRecord, ApprovalStore, Middleware, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { approvalStoreContract, type ContractCase } from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import { createApprovals, memoryApprovalStore } from '../../src/index.ts'
import { collect, interrupts, textTurn, toolTurn } from '../support/runs.ts'

const tool = (name: string, effect: Tool['effect'], needsApproval: boolean): Tool => ({
  name,
  description: `Runs ${name}.`,
  inputSchema: { type: 'object' },
  effect,
  needsApproval,
  execute: () => `${name} done`,
})

/** The interrupt of a run of a fresh agent with ids `<prefix>N`. */
async function interruptOf(
  prefix: string,
  tools: readonly Tool[],
  turn: readonly ModelStreamPart[],
  middleware: Middleware,
) {
  const agent = defineAgent({
    name: 'assistant',
    model: fakeModel([turn]),
    tools: [...tools],
    middleware: [middleware],
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds(prefix),
  })
  const events = await collect(agent.run('Do it.'))
  const [first] = interrupts(events)
  if (first === undefined) throw new Error(`the ${prefix} run was not interrupted`)
  return { events, request: first.request }
}

const outcomes = async (cases: readonly ContractCase[]) =>
  Promise.all(
    cases.map(async ({ name, run }) => ({
      name,
      passed: await run().then(
        () => true,
        () => false,
      ),
    })),
  )

/** A planted store that drops `field` from every record it is given. */
function droppingStore(field: 'effect' | 'requestReason') {
  return (): ApprovalStore => {
    const inner = memoryApprovalStore()
    const drop = (record: ApprovalRecord): ApprovalRecord => {
      const { [field]: _, ...kept } = record
      return kept
    }
    return { ...inner, put: (record) => inner.put(drop(record)) }
  }
}

describe('record', () => {
  it("FR-H8: given a tool with effect write that needs approval, a beforeTool interrupt with a reason on a call to a read tool, and a beforeModel interrupt with a reason, when the runs interrupt and record stores them, then the requests have effect write, read and none, each record has that effect and requestReason equal to the request's reason, and approvalStoreContract passes on memoryApprovalStore and fails on a planted store that drops either field", async () => {
    const write = await interruptOf(
      'write-',
      [tool('save_note', 'write', true)],
      toolTurn('save_note'),
      {},
    )
    const read = await interruptOf('read-', [tool('lookup', 'read', false)], toolTurn('lookup'), {
      beforeTool: () => ({ kind: 'interrupt', reason: 'Check the lookup first.' }),
    })
    const model = await interruptOf('model-', [], textTurn('Hello.'), {
      beforeModel: () => ({ kind: 'interrupt', reason: 'Confirm before answering.' }),
    })
    expect(write.request).toMatchObject({ reason: 'save_note needs approval', effect: 'write' })
    expect(read.request).toMatchObject({ reason: 'Check the lookup first.', effect: 'read' })
    expect(model.request).toMatchObject({ reason: 'Confirm before answering.' })
    expect('effect' in model.request).toBe(false)

    const store = memoryApprovalStore()
    const approvals = createApprovals({ store, clock: fixedClock(1_000) })
    for (const [run, effect] of [
      [write, 'write'],
      [read, 'read'],
      [model, undefined],
    ] as const) {
      await approvals.record(run.events, { assignees: ['ana'], ttlMs: 60_000 })
      const record = await store.get(run.request.requestId)
      expect(record?.effect).toBe(effect)
      expect(record && 'effect' in record).toBe(effect !== undefined)
      expect(record?.requestReason).toBe(run.request.reason)
    }

    const cases = approvalStoreContract(memoryApprovalStore)
    expect((await outcomes(cases)).filter((outcome) => !outcome.passed)).toEqual([])
    const kept = cases
      .map((c) => c.name)
      .filter((name) => /^put: keeps the effect and the requestReason/.test(name))
    expect(kept).toHaveLength(1)
    for (const field of ['effect', 'requestReason'] as const) {
      const planted = await outcomes(approvalStoreContract(droppingStore(field)))
      const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
      expect(failed).toEqual(expect.arrayContaining(kept))
    }
  })
})
