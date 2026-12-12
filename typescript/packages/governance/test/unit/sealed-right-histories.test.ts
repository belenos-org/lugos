// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Random histories over encrypted stores (ADR 0030, section 4): a run with parties whose calls are
// approved with or without an approver and an authorization, whose processes die at any save, whose
// rights service fails now and then. The oracle is what the tests gave and what the tool received.
import {
  type ApprovalAnswer,
  type AuthorizationRef,
  type CallApproval,
  defineAgent,
  type JsonValue,
  type PartyRef,
  type RunParties,
  type SavePort,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { seededRandom, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { encrypted, type KeyRing } from '../../src/index.ts'
import { callTurn, DAY, LEASE_MS, movableClock, textTurn, writeTool } from '../support/runs.ts'

type Given = {
  readonly approver?: PartyRef
  readonly authorization?: AuthorizationRef
}

/** Plays the history of `seed`: what it broke, and how many references the raw records sealed. */
async function history(seed: number, keys: KeyRing) {
  const { next, int } = seededRandom(seed)
  const often = (p: number) => next() < p
  const clock = movableClock(1_000)
  const raw = {
    runs: memoryRunStore<JsonValue>({ clock }),
    approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
  }
  const desk = createApprovals({
    store: encrypted(raw.approvals, { keys }),
    clock,
    runs: {
      store: encrypted(raw.runs, { keys }),
      ids: sequentialIds('lease-'),
      leaseMs: LEASE_MS,
    },
  })
  const agentRef: PartyRef = { kind: 'agent', subject: `PLANTED-agent-${seed}` }
  const user: PartyRef = { kind: 'user', issuer: 'PLANTED-issuer', subject: `PLANTED-user-${seed}` }
  const parties: RunParties | undefined = often(0.8)
    ? { agent: agentRef, ...(often(0.5) && { user }) }
    : undefined
  const given = new Map<string, Given>()
  const received: CallApproval[] = []
  const problems: string[] = []
  const tell = (problem: string) => problems.push(`seed ${seed}: ${problem}`)
  const names = ['send', 'post'].slice(0, int(1, 2))
  const ids = sequentialIds('a-')
  let calm = false
  let runId = ''

  /** One process: it starts or resumes the run, and dies at its save number `dies`. */
  async function process(resuming: boolean, dies: number) {
    let saves = 0
    let die = () => {}
    const died = new Promise<'killed'>((resolve) => {
      die = () => resolve('killed')
    })
    const mortal = (port: SavePort): SavePort => ({
      ...port,
      async save(save) {
        const saved = await port.save(save)
        if (saves++ < dies) return saved
        die()
        return new Promise(() => {})
      },
    })
    const agent = defineAgent({
      name: 'assistant',
      model: {
        id: 'test:model',
        async *stream({ messages }) {
          yield* messages.at(-1)?.role === 'tool' ? textTurn('Done.') : callTurn(names)
        },
      },
      tools: names.map((name) => ({
        ...writeTool(name),
        execute(_: unknown, { approval }: { readonly approval?: CallApproval }) {
          if (approval) received.push(approval)
          return 'done'
        },
      })),
      authorize({ approval }) {
        received.push(approval)
        if (!calm && often(0.2)) throw new Error('rights service down')
        return { kind: 'proceed' }
      },
      authorizeTimeoutMs: 1_000,
      budget: { maxSteps: 4 },
      clock,
      ids,
    })
    const live = async () => {
      const ready = resuming ? await desk.resumeOptions(runId) : undefined
      if (ready && !ready.ready) {
        if ('requests' in ready)
          await desk.record(ready.requests, { assignees: ['ana'], ttlMs: DAY })
        return 'reason' in ready ? ready.reason : 'recorded'
      }
      const durable = ready?.ready
        ? ready.durable
        : desk.durableRun({ ...(parties && { parties }) })
      const run = agent.run(ready ? undefined : 'Send it.', {
        ...(ready?.ready && ready),
        ...(durable && { durable: mortal(durable) }),
      })
      const events = []
      let end = 'none'
      for await (const event of run) {
        events.push(event)
        if (event.type === 'run.started') runId = event.runId
        if (event.type === 'run.finished') end = event.stopReason
      }
      if (end === 'interrupted') await desk.record(events, { assignees: ['ana'], ttlMs: DAY })
      return end
    }
    return Promise.race([died, live()])
  }

  let end = await process(false, often(0.5) ? int(1, 5) : 99)
  for (let round = 0; round < 20 && !['end', 'ended'].includes(end); round++) {
    calm = round > 6
    for (const { requestId } of await desk.queue({ assignee: 'ana' })) {
      const n = given.size
      const references: Given = {
        ...(often(0.6) && { approver: { kind: 'user', subject: `PLANTED-approver-${n}` } }),
        ...(often(0.6) && {
          authorization: {
            type: 'PLANTED-type',
            reference: `PLANTED-grant-${n}`,
            ...(often(0.5) && { validUntil: 987_654_321_000 }),
          },
        }),
      }
      given.set(requestId, references)
      const answer: ApprovalAnswer = { answer: 'approved' }
      await desk.answer(requestId, { ...answer, ...references, actor: 'ana' })
    }
    clock.set(clock.now() + LEASE_MS)
    end = await process(true, !calm && often(0.5) ? int(0, 6) : 99)
  }
  if (!['end', 'ended'].includes(end)) tell(`the run never ended: ${end}`)
  for (const { requestId, ...approval } of received) {
    const expected = { ...given.get(requestId), ...(parties && { parties }) }
    const [told, meant] = [approval, expected].map(
      ({
        approver,
        authorization,
        parties,
      }: Given & {
        readonly parties?: RunParties
      }) => JSON.stringify([approver, authorization, parties]),
    )
    if (told !== meant) tell(`received ${told}, not ${meant}`)
  }
  const stored = JSON.stringify([await raw.runs.load(runId), raw.approvals.toJSON()])
  if (/PLANTED|987654321000/.test(stored)) tell('a raw record holds a reference')
  return { problems, starts: received.length, sealed: stored.includes('"approver"') }
}

describe('encrypted stores, in random histories', () => {
  it('given random histories of a run with parties, approvers and authorizations over encrypted stores, with processes that die at a save and a rights service that fails, when each run is brought to its end, then every start receives exactly the references it was given and no raw record holds one', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const keys: KeyRing = { current: () => ({ id: 'k1', key }), byId: () => key }
    const played = []
    for (let seed = 1; seed <= 300; seed++) played.push(await history(seed, keys))
    expect(played.flatMap(({ problems }) => problems)).toEqual([])
    expect(played.filter(({ sealed }) => sealed).length).toBeGreaterThan(150)
    expect(played.filter(({ starts }) => starts > 0).length).toBeGreaterThan(290)
  }, 30_000)
})
