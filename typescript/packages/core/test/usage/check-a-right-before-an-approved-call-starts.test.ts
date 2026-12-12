// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check, when an approved tool call is about to start, that its approval still counts: the
// approver may have lost the right to approve while the run waited. `authorize` answers for the
// application; the tool receives the same approval, to exchange its reference for a fresh token.
// Guide: docs/guides/hitl.md, "Rights asked again at the start".
import {
  type Approvals,
  type AuthorizationRef,
  type Authorize,
  type AuthorizeRequest,
  type CallApproval,
  defineAgent,
  type ModelPort,
  type PartyRef,
  type RunParties,
  type SavePort,
  type Tool,
} from '@lugos/core'
import { describe, expect, it } from 'vitest'

// References that their issuers resolve: an OAuth `sub`, a SPIFFE ID, the id of a grant. Never a
// token.
const ana: PartyRef = { kind: 'user', issuer: 'https://id.example.org', subject: 'u-ana' }
const parties: RunParties = {
  agent: { kind: 'agent', subject: 'spiffe://example.org/agents/refunds' },
  user: { kind: 'user', issuer: 'https://id.example.org', subject: 'u-customer' },
}
const grant: AuthorizationRef = { type: 'grant', reference: 'grant-17' }

/** What the application's policy service knows: who may still approve a refund. */
type Policy = { readonly approvers: Set<string>; up: boolean }

/** One refund agent, its policy service, and what its tool and the service saw. */
function refunds() {
  const policy: Policy = { approvers: new Set(['u-ana']), up: true }
  const asked: AuthorizeRequest[] = []
  const paid: (CallApproval | undefined)[] = []
  const authorize: Authorize<Policy> = async (request, { context, signal }) => {
    // Pass `signal` to the service: it fires at the time limit and when the run is aborted.
    signal.throwIfAborted()
    asked.push(request)
    if (!context.up) throw new Error('the policy service does not answer')
    const approver = request.approval.approver?.subject ?? ''
    return context.approvers.has(approver)
      ? { kind: 'proceed' }
      : { kind: 'deny', reason: `${approver} may no longer approve refunds.` }
  }
  const refund: Tool<unknown, Policy> = {
    name: 'refund',
    description: 'Refunds an order.',
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute(_input, { approval }) {
      paid.push(approval)
      return 'refunded'
    },
  }
  const model: ModelPort = {
    id: 'demo:scripted',
    async *stream({ messages }) {
      const answered = messages.at(-1)?.role === 'tool'
      if (answered) yield { type: 'text-delta', delta: JSON.stringify(messages.at(-1)?.content) }
      else yield { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"order":"A-1001"}' }
      const reason = answered ? 'stop' : 'tool-calls'
      yield { type: 'finish', finishReason: { unified: reason } }
    },
  }
  const agent = defineAgent<Policy>({
    name: 'refunds',
    model,
    tools: [refund],
    authorize,
    // Shorter than the lease of a durable run, which is not renewed while `authorize` is asked.
    authorizeTimeoutMs: 2_000,
    budget: { maxSteps: 4 },
  })
  return { agent, policy, asked, paid }
}

// The port that makes the run durable carries its parties; `@lugos/hitl` gives one from
// `desk.durableRun({ parties })`.
const durable: SavePort = { journal: [], parties, save: async () => ({ kind: 'ok' }) }

describe('check a right before an approved call starts', () => {
  it('given a refund that Ana approved, when she still has the right, then the call runs with her approval; when she lost it, then the call does not start and the model reads why', async () => {
    for (const still of [true, false]) {
      const { agent, policy, asked, paid } = refunds()
      const first = await agent.run('Refund A-1001.', { context: policy, durable }).result
      if (first.state === undefined) return expect.fail('not interrupted')
      const requestId = first.state.approvals[0]?.requestId ?? ''
      if (!still) policy.approvers.delete('u-ana')

      const approvals: Approvals = {
        [requestId]: { answer: 'approved', approver: ana, authorization: grant },
      }
      const { output } = await agent.run(undefined, {
        resume: first.state,
        approvals,
        context: policy,
        durable,
      }).result
      const approval: CallApproval = { requestId, approver: ana, authorization: grant, parties }
      expect(asked).toMatchObject([
        { name: 'refund', input: { order: 'A-1001' }, effect: 'external', approval },
      ])
      expect(paid).toEqual(still ? [approval] : [])
      expect(output).toContain(still ? 'refunded' : 'u-ana may no longer approve refunds.')
    }
  })

  it('given a policy service that is down, when the run resumes, then it stops again with the same request, marked as held, and the same answer resumes it later', async () => {
    const { agent, policy, paid } = refunds()
    const first = await agent.run('Refund A-1001.', { context: policy }).result
    if (first.state === undefined) return expect.fail('not interrupted')
    const [request] = first.state.approvals
    const approvals: Approvals = {
      [request?.requestId ?? '']: { answer: 'approved', approver: ana },
    }
    policy.up = false
    const held = await agent.run(undefined, { resume: first.state, approvals, context: policy })
      .result
    expect(held.stopReason).toBe('interrupted')
    expect(held.state?.approvals).toEqual([{ ...request, held: 1 }])
    expect(paid).toEqual([])

    policy.up = true
    if (held.state === undefined) return
    const { stopReason } = await agent.run(undefined, {
      resume: held.state,
      approvals,
      context: policy,
    }).result
    expect(stopReason).toBe('end')
    expect(paid).toHaveLength(1)
  })
})
